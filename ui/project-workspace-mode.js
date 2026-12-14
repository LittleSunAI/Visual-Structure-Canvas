"use strict";

(()=>{
  const host=window.WorkspaceModeHost;
  if(!host)return;
  const {app,viewport,workspaceBody,leftHost,rightHost,chatHost}=host,{left,right,canvas,chat}=host.roots;
  const projectApi=window.desktopAPI?.projectCenter,checksApi=window.desktopAPI?.projectChecks;
  const esc=value=>window.SafeMarkdown?.escapeHtml?.(value)??String(value??"").replace(/[&<>"']/g,char=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]));
  const dialog=document.createElement("dialog");dialog.className="project-check-dialog";document.body.append(dialog);
  const settingsDialog=document.createElement("dialog");settingsDialog.className="project-settings-dialog";document.body.append(settingsDialog);
  const transferDialog=document.createElement("dialog");transferDialog.className="project-check-dialog project-transfer-dialog";document.body.append(transferDialog);
  const journalDialog=document.createElement("dialog");journalDialog.className="project-journal-dialog";document.body.append(journalDialog);
  const state={kind:null,busy:false,workflowLoad:0,workflowLoading:false,checksLoad:0,checksLoading:false,projectSession:null,catalog:null,modelCatalog:[],modelCatalogError:null,overview:null,detail:null,documents:[],selectedTaskId:null,selectedDocumentId:null,chatChannel:"advisor",query:"",documentArea:"all",messages:[],editingDocumentId:null,settingsDraft:null,settingsConfirmed:null,settingsBaseline:null,settingsOwner:null,promptSnapshot:null,selectedPromptId:null,settingsTab:"models",nextTransferRoute:"PROJECT",pendingPromptBundle:null,promptBundlePreview:null,checkOverview:null,checkSession:null,selectedFindingId:null,pendingCheckerId:null,checkFilters:{query:"",severity:"all",confidence:"all",checker:"all",status:"all",scope:"all",autoFix:"all"},pendingCheckScope:{scopeKind:"whole-project",capsuleIds:[],groupIds:[]}};
  let workflowRefreshTimer=null,checksRefreshTimer=null,checksDirty=false,quickSettingsSave=Promise.resolve();
  const selectedQuickEdits=[];
  const capsulePending=new Map(),capsuleExpanded=new Set(),documentDrafts=new Map(),acceptanceDrafts=new Map();
  let capsulesOpen=true,capsuleProjectId=null,capsuleScroll=0,activityOpen=false,trashOpen=false,trashTasks=[],overviewReading=false,overviewDirty=false,overviewNeedsDetail=false,overviewNeedsActivity=false,overviewNeedsSettings=false,workflowHiddenDirty=false,navigationTarget=null,transferTarget=null;
  let rightTab="tasks",journalRequest=0,journalPreviewRequest=0,journalRefreshTimer=null;
  const journalViews=new Map();
  const journalKey=()=>`${state.projectSession?.projectId||""}/${state.selectedTaskId||""}`;
  function journalView(){const key=journalKey();if(!journalViews.has(key)){journalViews.set(key,{filter:"all",density:"all",items:[],cursor:null,loaded:false,loading:false,error:"",scroll:0,unread:0,truncated:false});if(journalViews.size>8)journalViews.delete(journalViews.keys().next().value);}return journalViews.get(key);}
  const capsuleKey=(projectId,taskId)=>`${projectId}/${taskId}`;
  const capsuleCommandKey=(projectId,taskId,runId)=>`${projectId}/${taskId}/${runId||"ready"}`;
  let workflowZoom=1,zoomProjectId=null;
  function applyWorkflowZoom(){const plane=canvas.querySelector(".project-document-plane");if(plane)plane.style.zoom=String(workflowZoom);if(state.kind==="project-workflow")document.getElementById("zoomLabel").textContent=Math.round(workflowZoom*100)+"%";}
  function setWorkflowZoom(value,clientX=canvas.getBoundingClientRect().left+canvas.clientWidth/2,clientY=canvas.getBoundingClientRect().top+canvas.clientHeight/2){
    if(state.kind!=="project-workflow")return false;
    const next=Math.max(.55,Math.min(2,Number(value)||1)),previous=workflowZoom;if(next===previous)return true;
    const rect=canvas.getBoundingClientRect(),x=clientX-rect.left,y=clientY-rect.top,worldX=(canvas.scrollLeft+x)/previous,worldY=(canvas.scrollTop+y)/previous;
    workflowZoom=next;applyWorkflowZoom();canvas.scrollLeft=worldX*next-x;canvas.scrollTop=worldY*next-y;
    try{localStorage.setItem(`vsc-project-workflow-zoom:${zoomProjectId}`,String(next));}catch(_){}
    return true;
  }
  const documentDraftKey=(projectId,taskId,documentId)=>[projectId,taskId,documentId].join(":");
  const acceptanceDraftKey=(projectId,taskId,acceptanceId)=>[projectId,taskId,acceptanceId].join(":");
  function rememberAcceptanceDraft(){
    const form=right.querySelector("[data-user-acceptance-comment]");
    if(form)acceptanceDrafts.set(acceptanceDraftKey(form.dataset.projectId,form.dataset.taskId,form.dataset.acceptanceId),form.elements.comment.value);
  }
  function rememberDocumentDraft(){
    const editor=canvas.querySelector("[data-project-document-editor]");
    if(!editor||!state.projectSession||!state.selectedTaskId||!state.editingDocumentId)return;
    const doc=state.documents.find(item=>item.documentId===state.editingDocumentId);
    if(doc)documentDrafts.set(documentDraftKey(state.projectSession.projectId,state.selectedTaskId,doc.documentId),{content:editor.value,revision:doc.revision});
  }
  const workflowVisible=()=>state.kind==="project-workflow"&&document.getElementById("workspaceProjectsSurface")?.hidden!==false&&document.getElementById("workspaceControlCenterSurface")?.hidden!==false;
  const workspaceErrorCaption=Symbol("workspace-error-caption");
  function workspaceError(key,diagnostic){
    return Object.assign(new Error(diagnostic),{[workspaceErrorCaption]:key});
  }
  const showUiError=(error,key="generic",fallback="Действие не выполнено.")=>{
    const target=[transferDialog,settingsDialog,dialog].find(item=>item.open)||right;
    target.querySelector('[data-project-ui-error]')?.remove();
    const banner=document.createElement('div');
    banner.className='project-mode-error';
    banner.dataset.projectUiError='true';
    banner.setAttribute('role','alert');
    const diagnostic=error?.message||error;
    banner.textContent=String(diagnostic||fallback);
    target.prepend(banner);
    const review=state.kind==="project-checks"?window.ProjectCheckReviewError?.parse(error):null;
    const command=state.kind==="project-workflow"?labels.workflowCommandFailure(error):null;
    if(review){banner.title=review.diagnostic;banner.textContent=review.text;workflowBind(banner,review.key);}
    else if(command){banner.title=command.diagnostic;workflowBind(banner,command.key);}
    else if(state.kind==="project-workflow"&&labels.projectSettingsFailure(error).key)labels.showProjectSettingsFailure(banner,error);
    else if(error?.[workspaceErrorCaption]){
      banner.title=String(diagnostic);
      workflowBind(banner,error[workspaceErrorCaption]);
    }else if(!diagnostic)workflowBind(banner,"workflow.view.error."+key);
  };
  const quickSettingsOpen=()=>{try{return localStorage.getItem("vsc-project-workflow-quick-open")!=="false";}catch(_){return true;}};
  const routeKey=(kind,projectId=window.desktopAPI?.workspace?.binding?.()?.projectId)=>`vsc-workspace-route-v2:${projectId||"global"}:${kind}`;
  const persist=()=>{try{if(state.kind==="project-workflow")localStorage.setItem(routeKey(state.kind,viewBinding?.projectId),JSON.stringify({projectId:state.projectSession?.projectId||null,taskId:state.selectedTaskId||null,documentId:state.selectedDocumentId||null,channel:state.chatChannel,nextTransferRoute:state.nextTransferRoute}));if(state.kind==="project-checks")localStorage.setItem(routeKey(state.kind,viewBinding?.projectId),JSON.stringify({sessionId:state.checkSession?.sessionId||null,findingId:state.selectedFindingId||null}));}catch(_){}}
  const readRoute=kind=>{try{return JSON.parse(localStorage.getItem(routeKey(kind))||"null")||{};}catch(_){return {};}};
  const markdown=value=>window.SafeMarkdown?.render?.(value,{emptyHtml:'<p class="project-mode-empty">Документ пуст.</p>',tableWrapperClass:"markdown-table-wrap"})||esc(value).replace(/\n/g,"<br>");
  const phaseLabel=value=>({draft:"Подготовка с Ассистентом","reviewing-check-brief":"Уточнение задания","preparing-check":"Предпроверка материалов","mapping-scope":"Построение охвата","analyzing-parts":"Смысловое разделение","reviewing-scope":"Проверка охвата","reviewing-plan":"Проверка плана","waiting-permission":"Ожидает разрешения",auditing:"Проверка",paused:"Пауза",complete:"Завершено",attention:"Требует внимания",stopped:"Остановлено","reviewing-audit":"Разбор находок","reviewing-findings":"Согласование находок","grouping-fixes":"Группировка находок","deep-fix-analysis":"Анализ исправлений","reviewing-fix-plan":"План исправлений","preparing-fix-specifications":"Подготовка спецификаций","preparing-campaign":"Подготовка исправлений",fixing:"Исправление","integration-verify":"Интеграционная проверка",reauditing:"Финальная перепроверка","recovery-required":"Требуется восстановление"}[value]||value||"—");
  const modeLabel=value=>value==="quick"?"Быстрая":value==="semantic"?"По смысловым частям":"Пошаговая";
  const bytes=value=>{const amount=Number(value||0),i18n=window.CanvasI18n,locale=i18n?.getState().applied?.locale||'ru';if(locale!=='ru'&&Number.isFinite(amount)){const index=amount<1024?0:amount<1024**2?1:amount<1024**3?2:3,precision=index===0?0:index===3?2:1,unit=['bytes','kilobytes','megabytes','gigabytes'][index];return i18n.formatNumber(amount/1024**index,{minimumFractionDigits:precision,maximumFractionDigits:precision})+' '+i18n.t('checks.work.unit.'+unit);}if(amount<1024)return `${amount} Б`;if(amount<1024**2)return `${(amount/1024).toFixed(1)} КБ`;if(amount<1024**3)return `${(amount/1024**2).toFixed(1)} МБ`;return `${(amount/1024**3).toFixed(2)} ГБ`;};
  const labels=window.ProjectUILabels,label=labels.label,documentInfo=labels.documentInfo,promptInfo=labels.promptInfo;
  const workflowViewBindings=new WeakMap();
  function workflowSpan(key,fallback,args={}){return '<span data-workflow-view="'+esc(key)+'" data-workflow-view-args="'+esc(JSON.stringify(args))+'">'+esc(fallback)+'</span>';}
  function workflowEnumSpan(value){const key=labels.valueKey?.(value);return key?workflowSpan(key,label(value)):esc(label(value));}
  function workflowBind(node,key,{args={},attribute=null}={}){
    const i18n=window.CanvasI18n;if(!node||!i18n?.getState().applied)return;if(!attribute)node=node.querySelector?.(':scope > .shared-chat-role-label,:scope > .canvas-ui-label')||node;
    let bindings=workflowViewBindings.get(node);if(!bindings){bindings=new Map();workflowViewBindings.set(node,bindings);}const property=attribute||'textContent';let record=bindings.get(property);
    if(record?.key!==key){record?.dispose();record={key,args};bindings.set(property,record);record.dispose=i18n.bind(node,key,{attribute,args:()=>record.args});}
    else{record.args=args;const text=i18n.t(key,args),target=!attribute&&node.matches?.('button.canvas-ui-control')?node.querySelector(':scope > .canvas-ui-label')||node:node;if(attribute)node.setAttribute(attribute,text);else target.textContent=text;}
  }
  const checkSettingsMessages=new WeakMap();
  function showCheckSettingsMessage(form,text,key,args={},diagnostic=""){
    const target=form?.querySelector(".check-settings-error");
    if(!target)return;
    checkSettingsMessages.get(target)?.();
    checkSettingsMessages.delete(target);
    target.textContent=text;
    if(diagnostic)target.title=diagnostic;
    else target.removeAttribute("title");
    if(key&&window.CanvasI18n)checkSettingsMessages.set(target,CanvasI18n.bind(target,key,{args}));
  }
  function showCheckSettingsFailure(form,error,importing=false){
    const known=window.ProjectCheckReviewError?.parse(error);
    if(known){
      showCheckSettingsMessage(form,known.text,known.key,{},known.diagnostic);
      return;
    }
    const diagnostic=String(error?.message||error||"");
    const detail=diagnostic.replace(/^Error invoking remote method '[^']+': (?:\w+Error: |Error: )?/u,"");
    if(detail){
      showCheckSettingsMessage(form,detail,importing?null:"checks.settings.saveFailureDetail",{detail},diagnostic);
    }else{
      showCheckSettingsMessage(form,importing?"Текст не импортирован.":"Настройки не сохранены.",
        importing?"checks.settings.importFailure":"checks.settings.saveFailure");
    }
  }
  function confirmWorkflowTrash(title){
    const i18n=window.CanvasI18n;
    const message=i18n?.getState().applied
      ? i18n.t("workflow.view.trash.confirm",{title})
      : `Удалить задачу «${title}» в корзину? Чат и документы сохранятся; работа остановится.`;
    return window.confirm(message);
  }
  function promptFindingComment(disposition){
    const caption=label(disposition),i18n=window.CanvasI18n;
    const message=i18n?.getState().applied
      ? i18n.t("checks.work.dispositionComment",{disposition:caption})
      : `Комментарий к решению ${caption} (необязательно):`;
    return window.prompt(message,"");
  }
  function workflowStatusKey(task,pending){
    const run=task?.run;
    if(navigationTarget===task?.taskId)return 'workflow.view.opening';
    if(pending?.label)return 'workflow.view.'+({DELETE_TASK:'deleting',STOP_RUN:'control.STOPPING',PAUSE_RUN:'control.STOPPING',RESUME_RUN:'control.RESUMING'}[pending.type]||'starting');
    if(state.workflowReadError)return 'workflow.view.unavailable';
    if(!run)return 'workflow.view.ready';
    if(run.control?.state==='RESUMING'&&run.control.error)return 'workflow.view.control.waitConnection';
    if(['COMPLETED','STOPPED','RESUMING','STOPPING','PAUSE_PENDING','PAUSED','RUNNING','WAITING','NEEDS_ATTENTION'].includes(run.control?.state))return 'workflow.view.control.'+run.control.state;
    return labels.valueKey?.(run.status)||null;
  }
  const workflowWorkTemplates=new Set(["spec.AUTHOR","spec.CHECK","spec.ANALYZE","spec.EDIT","spec.SET_CHECK","spec.EXECUTE","spec.RESULT_CHECK","stepCheck","stepImplement","finalFix","finalCheck","finalFixGroup","finalCheckGroup","specCheck","specPrepare","programItem","userFix","programCheck","programPrepare","program","mapCheck","mapPrepare","groupCheck","groupPrepare","planWhole","planCheck","planPrepare","techCheck","techPrepare","sourceCheck","sourcePrepare","whole"]);
  function workflowActivityDisplay(item){
    const p=item?.presentation;if(p?.schemaVersion!=='WorkflowWorkPresentation.v1'||!workflowWorkTemplates.has(p.template))return item?.title||'';
    const args={...p.params};if(args.check)args.check=label(args.check);return window.CanvasI18n.t('workflow.activity.'+p.template,args);
  }
  function journalMessageMarkup(entry){
    return commandOutcomeMarkup(entry.text,window.SharedChatPresentation?.journalCommandOutcomeCaption(entry));
  }
  function checkHistoryMessageMarkup(message){
    return commandOutcomeMarkup(message.text||message.content,window.SharedChatPresentation?.commandOutcomeCaption(message));
  }
  function commandOutcomeMarkup(text,caption){
    if(!caption)return esc(text||"");
    return `<span data-journal-outcome="${esc(caption.key)}" data-journal-outcome-args="${esc(JSON.stringify(caption.args))}" title="${esc(text)}">${esc(text)}</span>`;
  }
  function localizeCommandOutcomes(scope){
    for(const node of scope.querySelectorAll('[data-journal-outcome]')){
      workflowBind(node,node.dataset.journalOutcome,{args:JSON.parse(node.dataset.journalOutcomeArgs)});
    }
  }
  function localizeJournalEntries(scope){
    const i18n=window.CanvasI18n;
    localizeCommandOutcomes(scope);
    for(const node of scope.querySelectorAll('[data-journal-time]')){
      const timestamp=new Date(node.dateTime);
      if(Number.isFinite(+timestamp))node.textContent=i18n.formatDate(timestamp,{
        year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'
      });
    }
  }
  function localizeWorkflowView(){
    const i18n=window.CanvasI18n;if(state.kind!=='project-workflow'||!i18n?.getState().applied)return;
    workflowBind(canvas,'workflow.view.draftCanvasHint',{attribute:'data-placeholder'});
    workflowBind(chat,'workflow.view.draftChatHint',{attribute:'data-placeholder'});
    for(const scope of [left,right,canvas,chat])for(const node of scope.querySelectorAll('[data-workflow-view]')){
      if(node.closest('.project-document-body,.project-document-editor,.codex-message,.project-journal-message-body,.project-activity-error-body,[contenteditable]'))continue;
      const args=JSON.parse(node.dataset.workflowViewArgs||'{}');if(node.dataset.workflowView.startsWith('workflow.activity.')&&args.check)args.check=label(args.check);workflowBind(node,node.dataset.workflowView,{args});
    }
    const bind=(scope,selector,id,attribute=null,args={})=>{for(const node of scope.querySelectorAll(selector))workflowBind(node,'workflow.view.'+id,{attribute,args});};
    for(const action of ['userPassed','userSkipped']){
      for(const node of chat.querySelectorAll('.codex-message > p[data-workflow-native-notice="'+action+'"]')){
        workflowBind(node,'workflow.progress.acceptance.'+action);
      }
    }
    for(const node of chat.querySelectorAll('.codex-message > p[data-workflow-handoff-notice]')){
      workflowBind(node,node.dataset.workflowHandoffNotice);
    }
    localizeJournalEntries(right);
    localizeCommandOutcomes(left);
    bind(right,'.project-right-tabs','rightPanel','aria-label');
    for(const attribute of ['title','aria-label'])bind(right,'[data-project-settings]','rightPanelSettings',attribute);
    bind(left,'[data-project-new-title]','taskName','placeholder');bind(left,'[data-project-new-title]','taskName','aria-label');bind(left,'[data-project-new-task]',creatingWorkflowTask?'creating':'createTask');bind(right,'.workflow-draft-info>small','draftInfo');const draftTitle=right.querySelector('[data-workflow-draft-title]');if(draftTitle)draftTitle.textContent=workflowNewDraft().title.trim()||i18n.t('nav.newTask');
    bind(left,'[data-workflow-task-query]','taskQuery','placeholder');bind(left,'[data-workflow-task-query]','taskQueryAria','aria-label');
    for(const task of state.overview?.tasks||[]){const card=left.querySelector('[data-project-capsule="'+CSS.escape(task.taskId)+'"]');if(!card)continue;const pending=capsulePending.get(capsuleCommandKey(state.projectSession?.projectId,task.taskId,task.run?.runId)),key=workflowStatusKey(task,pending),status=card.querySelector('.project-task-capsule-title small');if(key){workflowBind(status,key==='workflow.view.ready'?'workflow.view.readyShort':key);workflowBind(status,key,{attribute:'title'});}for(const [action,id]of [['go','openTask'],['stop','stopAction'],['primary',card.querySelector('[data-project-capsule-command]')?.dataset.projectCapsuleCommand==='TRANSFER_TO_WORK'?'start':card.querySelector('[data-project-capsule-command]')?.dataset.projectCapsuleCommand==='RESUME_RUN'?'resume':'pause']]){const button=card.querySelector('[data-project-capsule-action="'+action+'"]');workflowBind(button,'workflow.view.'+id,{attribute:'title'});workflowBind(button,'workflow.view.actionNamed',{attribute:'aria-label',args:{action:i18n.t('workflow.view.'+id),title:task.title}});}const summary=card.querySelector('[data-project-capsule-details]>summary');workflowBind(summary,'workflow.view.taskDetails',{attribute:'title'});workflowBind(summary,'workflow.view.taskDetailsNamed',{attribute:'aria-label',args:{title:task.title}});}
    for(const node of left.querySelectorAll('[data-project-task-group]>summary>span>[data-workflow-view]'))workflowBind(node,node.dataset.workflowView,{attribute:'title',args:JSON.parse(node.dataset.workflowViewArgs||'{}')});
    for(const time of left.querySelectorAll('[data-workflow-time]'))workflowBind(time,'workflow.view.'+time.dataset.workflowTime,{attribute:'title'});
    bind(left,'[data-project-trash-toggle]','trash');bind(left,'[data-project-trash-toggle]','taskTrash','title');bind(left,'[data-project-trash-toggle]','taskTrash','aria-label');
    const task=state.detail?.task,run=state.detail?.run;
    const compact=right.querySelector('.project-activity-compact');if(compact){
      const code=run?.control?.state,statusKey=!run?'workflow.view.ready':code==='RESUMING'&&run.control.error?'workflow.view.control.waitConnection':['COMPLETED','STOPPED','RESUMING','STOPPING','PAUSE_PENDING','PAUSED','RUNNING','WAITING','NEEDS_ATTENTION'].includes(code)?'workflow.view.control.'+code:labels.valueKey?.(run.status);
      if(statusKey)workflowBind(compact.querySelector('strong'),statusKey);
      const item=run?.activity?.items?.[0],part=[run?.status==='COMPLETED'?null:run?.stage?activityStageName(run.stage):i18n.t('workflow.view.discussion'),workflowActivityDisplay(item),item?.attemptNo?i18n.t('workflow.view.attempt',{count:item.attemptNo}):null,run?.progress?.completedExecutionJobs?i18n.t('workflow.view.executionJobs',{count:run.progress.completedExecutionJobs}):null,run?.progress?.completedChecks?i18n.t('workflow.view.checkJobs',{count:run.progress.completedChecks}):null].filter(Boolean).join(' · '),caption=compact.querySelector('span');if(caption){caption.textContent=part;caption.title=part;}
    }

    for(const scope of [canvas,right])for(const node of scope.querySelectorAll('[data-workflow-document-info]')){const doc=state.documents.find(d=>d.documentId===node.dataset.workflowDocumentInfo);if(doc)node.textContent=documentInfo(doc)[Number(node.dataset.workflowDocumentInfoIndex)||0];}
    for(const option of canvas.querySelectorAll('[data-project-nav-document] option')){const doc=state.documents.find(d=>d.documentId===option.value);if(doc)option.textContent=documentInfo(doc)[0];}
    for(const button of right.querySelectorAll('[data-project-document]')){const doc=state.documents.find(d=>d.documentId===button.dataset.projectDocument);if(!doc)continue;button.title=documentInfo(doc)[1];const title=button.querySelector('strong'),description=button.querySelector('span');if(title)title.textContent=documentInfo(doc)[0];if(description)description.textContent=doc.available===false?i18n.t('workflow.view.docEmpty'):documentInfo(doc)[1];}
    for(const option of right.querySelectorAll('[data-project-document-area] option'))workflowBind(option,'workflow.view.area.'+option.value);
    bind(right,'[data-project-mode-search]','docQuery','placeholder');bind(right,'[data-project-document-area]','docArea','aria-label');
    bind(chat,'[data-project-channel="advisor"]','chat.assistant');bind(chat,'[data-project-channel="thinker"]','chat.thinker');bind(chat,'.project-channel-switch','chat.channels','aria-label');
    const hint=task?.recordStatus!=='ACTIVE'?'chat.archived':state.chatChannel==='thinker'?(run?'chat.technical':'chat.notActivated'):'chat.discussion';
    bind(chat,'.project-mode-chat-history > .project-mode-empty',hint);bind(chat,'textarea[name="message"]',state.chatChannel==='thinker'?'chat.technicalPlaceholder':'chat.discussPlaceholder','placeholder');
    const transfer=workflowTransferPresentation(state.detail?.launchPreview,task);
    bind(chat,'[data-project-workflow-action="transfer"]',transfer.actionKey);
    const preview=chat.querySelector("[data-workflow-launch-caption]");
    if(preview&&transfer.previewKey){
      workflowBind(preview,"workflow.view."+transfer.previewKey);
      if(!transfer.diagnostic)workflowBind(preview,"workflow.view."+transfer.previewKey,{attribute:"title"});
    }
    bind(chat,'.shared-chat-task-selector','chat.taskAria','aria-label');bind(chat,'.shared-chat-task-selector','chat.chooseTask','title');bind(chat,'[data-project-open-new]','chat.newTask','title');bind(chat,'[data-project-open-new]','chat.newTask','aria-label');bind(chat,'[data-project-local-stop]','chat.stopReply','title');
    bind(chat,'[data-project-attach]','chat.attachment','title');bind(chat,'[data-project-attach]','chat.attachment','aria-label');bind(chat,'[data-project-voice]','chat.voice','aria-label');bind(chat,'[data-project-voice-cancel]','chat.cancelVoice');bind(chat,'[data-project-voice-retry]','chat.retryVoice');
    window.WorkflowWorkerView?.localize(right.querySelector('[data-right-page="chats"]'));
    for(const node of [...right.querySelectorAll('[data-user-acceptance-comment] textarea'),...chat.querySelectorAll('[data-user-acceptance-comment] textarea')]){workflowBind(node,'workflow.progress.acceptance.comment',{attribute:'placeholder'});workflowBind(node,'workflow.progress.acceptance.comment',{attribute:'aria-label'});}for(const scope of [right,chat])for(const node of scope.querySelectorAll('[data-project-answer-form] input[name="answer"]')){workflowBind(node,'workflow.progress.question.answer',{attribute:'placeholder'});workflowBind(node,'workflow.progress.question.answer',{attribute:'aria-label'});}
    localizeJournalCaption();for(const option of right.querySelectorAll('[data-journal-filter] option'))workflowBind(option,'workflow.progress.history.type.'+option.value);for(const option of right.querySelectorAll('[data-journal-density] option'))workflowBind(option,'workflow.progress.history.level.'+option.value);for(const [selector,key,attribute]of [['[data-journal-filter]','filter','aria-label'],['[data-journal-density]','density','aria-label'],['[data-journal-density]','densityHint','title']])for(const node of right.querySelectorAll(selector))workflowBind(node,'workflow.progress.history.'+key,{attribute});
    const send=chat.querySelector('[data-project-chat-form] [type="submit"]');if(send){send.dataset.i18nSendKey='action.send';window.SharedChatPresentation?.decorateSend(send);}
    for(const [action,id]of [['RESUME_RUN','resume'],['PAUSE_RUN','pause'],['STOP_RUN','stop']])bind(canvas,'[data-project-workflow-action="'+action+'"]',id);
  }
  window.CanvasI18n?.subscribe(()=>localizeWorkflowView());
  const options=(values,current)=>values.map(value=>`<option value="${esc(value)}"${labels.valueKey?.(value)?' data-i18n-key="'+labels.valueKey(value)+'"':''}${String(value)===String(current)?" selected":""}>${esc(label(value))}</option>`).join("");
  const fallbackReasoningEfforts=Object.freeze(["low","medium","high","xhigh","max","ultra"]);
  const catalogModel=id=>state.modelCatalog.find(item=>item.id===id);
  const reasoningEfforts=(modelId,current,{allowAuto=false}={})=>{
    const model=catalogModel(modelId),supported=(model?.supportedReasoningEfforts||[]).map(item=>item?.reasoningEffort||item).filter(Boolean),values=supported.length?[...new Set(supported)]:[...fallbackReasoningEfforts];
    if(current&&!values.includes(current)&&!model)values.unshift(current);
    return allowAuto?["",...values]:values;
  };
  const reasoningOptions=(modelId,current,{allowAuto=false}={})=>reasoningEfforts(modelId,current,{allowAuto}).map(value=>`<option value="${esc(value)}"${String(value)===String(current)?" selected":""}${value?(labels.valueKey?.(value)?' data-i18n-key="'+labels.valueKey(value)+'"':''):' data-i18n-key="models.auto"'}>${value?esc(label(value)):"Авто"}</option>`).join("");
  const modelOptions=(current,{allowAuto=false}={})=>{
    const models=state.modelCatalog.map(item=>({id:item.id,title:item.displayName||item.id}));
    if(current&&!models.some(item=>item.id===current))models.unshift({id:current,title:current});
    return `${allowAuto?'<option value="" data-i18n-key="models.application"'+(current?'':' selected')+'>Модель приложения</option>':""}${models.map(item=>`<option value="${esc(item.id)}"${item.id===current?" selected":""}>${esc(item.title)}</option>`).join("")}`;
  };
  const preferredReasoningEffort=(modelId,current,{allowAuto=false}={})=>{
    if(allowAuto&&!modelId)return current||"";
    const model=catalogModel(modelId),values=reasoningEfforts(modelId,"",{allowAuto:false});
    return values.includes(current)?current:(model?.defaultReasoningEffort&&values.includes(model.defaultReasoningEffort)?model.defaultReasoningEffort:values[0]||current||"");
  };
  async function refreshModelCatalog(){
    state.modelCatalogError=null;
    try{
      const loader=window.desktopAPI?.codex?.loadModels;if(!loader)throw workspaceError("models.catalogNoLoader","Каталог моделей недоступен.");
      const result=await loader(),models=result?.modelCatalog?.models;
      if(!Array.isArray(models)||!models.length)throw workspaceError("models.catalogEmpty","Каталог моделей пуст.");
      state.modelCatalog=models.filter(item=>item?.id);
    }catch(error){
      state.modelCatalogError={
        diagnostic:String(error?.message||"Не удалось загрузить каталог моделей."),
        captionKey:error?.[workspaceErrorCaption]||"models.catalogReadFailed"
      };
    }
    return state.modelCatalog;
  }
  function bindModelCatalogWarning(target,i18n){
    const failure=state.modelCatalogError;
    if(!target||!failure)return;
    target.title=failure.diagnostic;
    i18n.bind(target,"models.catalogUnavailable",{args:()=>({error:i18n.t(failure.captionKey)})});
  }
  const lines=value=>String(value||"").split(/\r?\n/u).map(item=>item.trim()).filter(Boolean);
  const jsonArray=(form,name,fallback=[])=>{const source=String(new FormData(form).get(name)||"").trim();if(!source)return fallback;const value=JSON.parse(source);if(!Array.isArray(value))throw new Error(`${name} должен содержать JSON-массив.`);return value;};
  const jsonObject=(form,name,fallback={})=>{const source=String(new FormData(form).get(name)||"").trim();if(!source)return fallback;const value=JSON.parse(source);if(!value||typeof value!=="object"||Array.isArray(value))throw new Error(`${name} должен содержать JSON-объект.`);return value;};
  const documentArea=doc=>{const path=String(doc.relativePath||"").toUpperCase();if(doc.ownerRole==="attachment"||doc.scope==="attachment")return "attachment";if(doc.ownerRole==="advisor"||doc.scope==="advisor")return "advisor";if(path.includes("VERIFICATION"))return "verification";if(path.includes("PLAN"))return "plan";if(path.includes("TECH"))return "tech";if(doc.readOnly||String(doc.scope||"").toLowerCase()==="source")return "source";return "other";};
  const technicalDocument=doc=>Boolean(doc.derived)||/manifest\.json$/iu.test(doc.relativePath||"");
  const documentOwner=doc=>doc.ownerRole==="attachment"||doc.scope==="attachment"?"attachment":doc.ownerRole==="advisor"||doc.scope==="advisor"?"advisor":"thinker";
  const roleLabels=labels.roles;

  const workflowWorkers=window.WorkflowWorkerView.create({
    api:window.desktopAPI.workspace.globalCenter,
    getContext:()=>{
      if(state.kind!=='project-workflow'||rightTab!=='chats'||host.app.dataset.workflowDraftView==='true'||!state.detail?.run)return null;
      const binding=window.desktopAPI.workspace.binding();if(!binding?.projectId||binding.projectId!==viewBinding?.projectId||binding.contextEpoch!==viewBinding?.contextEpoch)return null;
      return {projectId:binding.projectId,contextEpoch:binding.contextEpoch,nativeProjectId:state.projectSession.projectId,taskId:state.selectedTaskId,runId:state.detail.run.runId,owner:viewOwner,workItems:state.detail.run.workItems||[]};
    },
    onChange:()=>{const pane=right.querySelector('[data-right-page="chats"]');if(state.kind==='project-workflow'&&rightTab==='chats'&&pane){window.SidebarPanels.set(pane,workflowWorkers.markup());window.WorkflowWorkerView.localize(pane);}},
    roleLabel:role=>roleLabels[role]||role,stateLabel:label,markdown,escapeHtml:esc
  });
  right.addEventListener('click',event=>{const button=event.target.closest('button');if(state.kind==='project-workflow'&&rightTab==='chats'&&button&&workflowWorkers.action(button)){event.preventDefault();event.stopImmediatePropagation();}},true);
  right.addEventListener('keydown',event=>{if(!event.target.matches('.workflow-worker-tabs button')||!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;const buttons=[...event.target.parentNode.children],at=buttons.indexOf(event.target),next=event.key==='Home'?0:event.key==='End'?buttons.length-1:(at+(event.key==='ArrowRight'?1:-1)+buttons.length)%buttons.length;event.preventDefault();buttons[next].click();buttons[next].focus();});

  const ownerLabel=doc=>documentOwner(doc)==="attachment"?"Переданные документы":roleLabels[documentOwner(doc)];
  function workflowOwnerMarkup(doc){const role=documentOwner(doc);return workflowSpan(role==='attachment'?'workflow.view.lane.attachment':'project.roles.'+role,ownerLabel(doc));}
  const groupDocuments=documents=>{const groups=new Map();for(const doc of documents){const key=ownerLabel(doc);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(doc);}return [...groups.entries()];};
  const questionCard=q=>q?`<article class="project-mode-card project-question-card"><h3>${progressSpan("question.heading")}</h3><p>${esc(q.prompt)}</p>${q.kind==="choice"?`<div class="project-question-options">${(q.options||[]).map(option=>`<button type="button" data-project-answer-option="${esc(option.id)}"><strong>${esc(option.label)}</strong><span>${esc(option.how)}</span>${option.pros?.length?`<small>${progressSpan("question.pros")} ${esc(option.pros.join("; "))}</small>`:""}${option.cons?.length?`<small>${progressSpan("question.cons")} ${esc(option.cons.join("; "))}</small>`:""}${option.consequences?.length?`<small>${progressSpan("question.consequences")} ${esc(option.consequences.join("; "))}</small>`:""}</button>`).join("")}</div>`:""}${q.recommendedOptionId?`<p><strong>${progressSpan("question.recommendation")}</strong> ${esc((q.options||[]).find(item=>item.id===q.recommendedOptionId)?.label||q.recommendedOptionId)}${q.recommendationReason?` — ${esc(q.recommendationReason)}`:""}</p>`:""}<form data-project-answer-form><input name="answer" placeholder="Свой ответ" aria-label="Свой ответ" required><button type="submit" class="primary">${progressSpan("question.submit")}</button></form></article>`:"";
  const findingScopeState=finding=>{const anchors=finding.anchors||[];if(!anchors.length||anchors.every(item=>item.state==="unmapped"||!item.path))return "unmapped";if(anchors.some(item=>item.state==="stale"))return "stale";return "mapped";};
  const findingAutoFixEligible=finding=>Boolean(finding.state==="active"&&finding.confirmation==="confirmed"&&finding.severity!=="critical"&&(finding.anchors||[]).some(item=>item.path&&item.state!=="stale"&&item.state!=="unmapped"));
  function expandProjectChat(){if(app.classList.contains("codex-collapsed"))document.getElementById("toggleCodexChat")?.click();}

  let viewOwner=null,viewBinding=null,shellLoad=null;
  let checkExecution=null,checkExecutionRead=null,checkExecutionReadAgain=false,checkExecutionSequence=0,pendingCheckExecution=null;
  function checkExecutionView(){
    const value=checkExecution;if(value?.status!=='available')return null;const action=value.control?.action,held=value.phase==='paused'&&!value.busy&&!value.effectUnconfirmed;
    return {...value,ownerId:value.sessionId,title:'Проверка · '+value.title+' · '+(value.effectUnconfirmed?'Остановка не подтверждена':phaseLabel(value.phase)),activeAction:held&&action!=='continue'?(action==='interrupt'?'interrupt':'pause'):null,pendingAction:action==='continue'&&value.stopProofRequired?'continue':value.pauseRequested&&!held?(action==='interrupt'?'interrupt':'pause'):null};
  }
  function refreshCheckExecution(){
    if(state.kind!=='project-checks'||!checksApi?.executionContext)return Promise.resolve(null);if(checkExecutionRead){checkExecutionReadAgain=true;return checkExecutionRead;}const owner=viewOwner,binding={...(window.desktopAPI.workspace.binding()||{})},serial=++checkExecutionSequence,current=()=>state.kind==='project-checks'&&viewOwner===owner&&host.activeOwner===owner&&JSON.stringify(window.desktopAPI.workspace.binding())===JSON.stringify(binding);
    const work=(async()=>{do{checkExecutionReadAgain=false;let value=null;try{value=await checksApi.executionContext(binding);}catch(_){}if(!current()||serial!==checkExecutionSequence)return null;checkExecution=value;const form=chat.querySelector('[data-check-chat-form]');if(form)window.SharedChatView?.get(form)?.setExecution(checkExecutionView());}while(checkExecutionReadAgain&&current());return checkExecution;})().finally(()=>{if(checkExecutionRead===work)checkExecutionRead=null;});checkExecutionRead=work;return work;
  }
  async function checkExecutionCommand(action,captured){
    if(!checksApi?.controlExecution||!captured?.allowedActions?.includes(action))return;const owner=viewOwner,binding={...(window.desktopAPI.workspace.binding()||{})},nativeAction=action==='pause'?'pause-boundary':action;
    const request=pendingCheckExecution?.projectId===binding.projectId&&pendingCheckExecution.action===nativeAction?pendingCheckExecution.request:{sessionId:captured.sessionId,operationId:captured.operationId,commandId:'checks-control-'+crypto.randomUUID(),contextRevision:captured.context.revision,expectedRevision:captured.sessionRevision,action:nativeAction};pendingCheckExecution={projectId:binding.projectId,action:nativeAction,request};const current=()=>state.kind==='project-checks'&&viewOwner===owner&&JSON.stringify(window.desktopAPI.workspace.binding())===JSON.stringify(binding);
    try{await checksApi.controlExecution(request,binding);if(pendingCheckExecution?.request===request)pendingCheckExecution=null;}catch(error){if(/STALE_PROJECT_CHECK_REVISION|TARGET_MISMATCH|EXECUTION_CONTROL_CONFLICT/.test(String(error.code)+' '+error.message)&&pendingCheckExecution?.request===request)pendingCheckExecution=null;if(current())showCheckError(error);}finally{if(current())await refreshCheckExecution();}
  }
  function showRoots(kind){
    checkExecution=null;checkExecutionRead=null;checkExecutionReadAgain=false;checkExecutionSequence++;
    viewBinding={...(window.desktopAPI?.workspace?.binding?.()||{})};
    state.kind=kind;app.classList.toggle("project-workflow-mode",kind==="project-workflow");app.classList.toggle("project-checks-mode",kind==="project-checks");
    viewOwner=host.activate(kind,{chatLabel:kind==="project-checks"?"Чат проверки проекта":"Чат внедрения"});canvas.dataset.kind=kind==="project-checks"?"checks":"workflow";
    if(kind==='project-checks')void refreshCheckExecution();
  }
  function clearCheckMarkers(){document.querySelectorAll(".code-map-node.project-check-finding-node").forEach(node=>{node.classList.remove("project-check-finding-node");delete node.dataset.projectCheckCount;delete node.dataset.projectCheckFindingIds;});}
  function applyCheckMarkers(){
    clearCheckMarkers();const counts=new Map();
    for(const marker of state.checkSession?.auditMap?.markers||[]){if(!marker.nodeId)continue;counts.set(marker.nodeId,(counts.get(marker.nodeId)||0)+1);}
    for(const [id,count]of counts){const node=document.querySelector(`.code-map-node[data-code-node-id="${CSS.escape(id)}"],.code-map-node[data-logical-node-id="${CSS.escape(id)}"]`),findingIds=(state.checkSession?.auditMap?.markers||[]).filter(item=>item.nodeId===id).map(item=>item.findingId);if(node){node.classList.add("project-check-finding-node");node.dataset.projectCheckCount=String(count);node.dataset.projectCheckFindingIds=findingIds.join(",");}}
  }
  async function close({skipBackend=false}={}){
    workflowWorkers.close();workflowMaterialPreview?.close();workflowMaterialPreview=null;
    if(state.kind)persist();
    if(shellLoad){shellLoad.retired=true;clearTimeout(shellLoad.timer);for(const part of shellLoad.parts?.values()||[]){clearTimeout(part.timer);part.cancel?.();}shellLoad=null;}
    rememberDocumentDraft();
    rememberAcceptanceDraft();
    if(state.kind==="project-checks")rememberCheckLayout();
    rememberComposer();if(voiceController)void Promise.resolve(voiceController.destroy()).catch(()=>{});voiceController=null;composerKey=null;
    const previousKind=state.kind,previousSessionId=state.projectSession?.projectCenterSessionId;
    clearTimeout(workflowRefreshTimer);clearTimeout(checksRefreshTimer);workflowRefreshTimer=null;checksRefreshTimer=null;state.workflowLoad+=1;state.checksLoad+=1;state.workflowLoading=false;state.checksLoading=false;overviewDirty=false;overviewNeedsDetail=false;overviewNeedsActivity=false;overviewNeedsSettings=false;
    checksDirty=false;overviewReading=null;
    if(transferDialog.open){transferDialog.returnValue="cancel";transferDialog.close("cancel");}
    state.kind=null;lastFocusedDocument=null;state.projectSession=null;state.catalog=null;state.overview=null;state.detail=null;state.documents=[];state.messages=[];state.checkOverview=null;state.checkSession=null;clearCheckMarkers();
    app.classList.remove("project-workflow-mode","project-checks-mode");host.deactivate(viewOwner);viewOwner=null;
    window.refreshCanvasZoomLabel?.();
    if(previousKind==="project-checks")window.ProjectChecksCodeMapBridge?.restore?.();
    // An accepted send owns its session until the request settles, independently
    // of which workspace is visible. Navigation itself never waits for the model.
    if(!skipBackend&&previousSessionId&&projectApi&&![...chatPending.values()].some(item=>item.sessionId===previousSessionId))void projectApi.closeSession(previousSessionId).catch(()=>{});
  }

  async function prepare(kind,route={},isCurrent=()=>true){
    // Resolve both the binding and remembered route before the first await.
    const remembered={...readRoute(kind),...route},projectId=window.desktopAPI?.workspace?.binding?.()?.projectId||null;
    if(kind==="project-checks"){
      if(!checksApi)throw workspaceError("workflow.view.error.checkBackendUnavailable","Контур проверки проекта недоступен.");
      const overview=await checksApi.overview();if(!isCurrent())return null;
      const id=remembered.sessionId===null?null:remembered.sessionId&&overview.sessions.some(item=>item.sessionId===remembered.sessionId)?remembered.sessionId:overview.sessions[0]?.sessionId||null,session=id?await checksApi.session(id):null;
      return isCurrent()?{kind,overview,session,remembered}:null;
    }
    if(kind!=="project-workflow"||!projectApi)throw workspaceError("workflow.view.error.workflowBackendUnavailable","Проектный контур недоступен.");
    const projectSession=await projectApi.openSession(projectId);
    try{
      if(!isCurrent())return null;
      const overview=await projectApi.overview(projectSession.projectCenterSessionId);if(!isCurrent())return null;
      const rememberedTrash=remembered.taskId&&!overview.tasks.some(task=>task.taskId===remembered.taskId)?(await projectApi.trash(projectSession.projectCenterSessionId)).tasks.find(task=>task.taskId===remembered.taskId):null;
      if(!isCurrent())return null;
      const selectedTaskId=remembered.taskId&&(overview.tasks.some(task=>task.taskId===remembered.taskId)||rememberedTrash)?remembered.taskId:overview.tasks[0]?.taskId||null;
      const detail=selectedTaskId?await projectApi.detail(projectSession.projectCenterSessionId,selectedTaskId):null;if(!isCurrent())return null;
      const [documents,channels,settings]=await Promise.all([selectedTaskId?projectApi.section(projectSession.projectCenterSessionId,selectedTaskId,"documents",{runId:detail.run?.runId}):{items:[]},selectedTaskId?projectApi.section(projectSession.projectCenterSessionId,selectedTaskId,"channels",{}):{items:[]},projectApi.settings(projectSession.projectCenterSessionId,selectedTaskId)]);
      if(!isCurrent())return null;
      return {kind,projectSession,overview,detail,documents:documents.items||[],messages:channels.items||[],settings,selectedTaskId,remembered};
    }finally{if(!isCurrent())void projectApi.closeSession(projectSession.projectCenterSessionId).catch(()=>{});}
  }
  function discard(prepared){
    const sessionId=prepared?.kind==="project-workflow"?prepared.projectSession?.projectCenterSessionId:null;
    if(sessionId&&sessionId!==state.projectSession?.projectCenterSessionId)void projectApi.closeSession(sessionId).catch(()=>{});
  }
  function applyPrepared(prepared,route={}){
    if(prepared.kind==="project-checks"){
      if(state.checkOverview?.projectRoot!==prepared.overview.projectRoot)state.checkPreparation=null;
      state.checkOverview=prepared.overview;state.checkSession=prepared.session;state.selectedFindingId=prepared.remembered.findingId||null;
      const owner=viewOwner;persist();renderChecks();setTimeout(()=>{if(state.kind==="project-checks"&&viewOwner===owner&&host.activeOwner===owner)applyCheckMarkers();},60);return;
    }
    state.catalog={items:[{projectId:prepared.projectSession.projectId}],loaded:false};state.projectSession=prepared.projectSession;state.overview=prepared.overview;state.selectedTaskId=prepared.selectedTaskId;state.detail=prepared.detail;state.documents=prepared.documents;state.messages=prepared.messages;state.settingsConfirmed=prepared.settings;if(!settingsDialog.open)state.settingsDraft=prepared.settings;
    const remembered=prepared.remembered;state.chatChannel=["advisor","thinker"].includes(remembered.channel)?remembered.channel:state.chatChannel;state.nextTransferRoute=["PROJECT","DIRECT"].includes(remembered.nextTransferRoute)?remembered.nextTransferRoute:state.nextTransferRoute;state.selectedDocumentId=remembered.documentId&&prepared.documents.some(doc=>doc.documentId===remembered.documentId)?remembered.documentId:prepared.documents[0]?.documentId||null;
    persist();renderWorkflow();
  }

  function shellIsVisible(entry){
    const binding=window.desktopAPI?.workspace?.binding?.()||{};
    return shellLoad===entry&&!entry.retired&&state.kind===entry.kind&&viewOwner===entry.owner&&host.activeOwner===entry.owner&&binding.projectId===entry.binding.projectId&&binding.contextEpoch===entry.binding.contextEpoch;
  }
  function renderShell(entry,error=null){
    if(!shellIsVisible(entry))return;
    const checks=entry.kind==="project-checks";
    const loadText=(key,fallback)=>loadStatusSpan(`workflow.view.load.${key}`,fallback);
    const title=checks?loadStatusSpan('app.projectCheck','Проверка проекта'):loadStatusSpan('app.implementation','Внедрение');
    const message=error?loadErrorMarkup(error):loadText('projectData','Загружаются данные проекта…');
    const status=error?loadText('shellUnavailable','Данные временно недоступны'):loadText('shellLoading','Загрузка…');
    const retry=entry.reading?loadText('shellWaiting','Ожидается завершение запроса…'):loadText('shellRetry','Повторить загрузку');
    left.innerHTML=`<header class="project-mode-head"><strong>${title}</strong></header><p class="project-mode-empty">${status}</p>`;
    right.innerHTML=`<p class="project-mode-empty">${loadText('background','Работа проекта продолжается в фоне.')}</p>`;
    canvas.innerHTML=`<div class="project-mode-empty project-mode-load-status" role="${error?"alert":"status"}">${message}${error?`<p><button type="button" data-project-shell-retry${entry.reading?" disabled":""}>${retry}</button></p>`:""}</div>`;
    window.SharedChatView?.loading(chat,{kind:entry.kind,...(error?{message:'Данные чата временно недоступны.',messageKey:'workflow.view.load.chatUnavailable'}:{})});
    localizeLoadIndicators();
  }
  function startShellRead(entry){
    if(entry.kind==="project-workflow")entry.ready=loadWorkflowView(entry);
    if(entry.kind==="project-checks")entry.ready=loadChecksView(entry);
    return entry.ready;
  }
  function openShell(kind,route={}){
    if(!["project-workflow","project-checks"].includes(kind))return false;
    // close() detaches the shared roots synchronously; session disposal is background.
    void close();showRoots(kind);
    if(kind==="project-workflow"){state.executionContext=null;state.settingsConfirmed=null;state.settingsDraft=null;state.selectedTaskId=null;state.selectedDocumentId=null;state.editingDocumentId=null;}
    const entry={kind,route:{...route},owner:viewOwner,binding:{...(window.desktopAPI?.workspace?.binding?.()||{})},reading:false,retired:false};
    shellLoad=entry;startShellRead(entry);return true;
  }
  canvas.addEventListener("click",event=>{if(event.target.closest("[data-project-shell-retry]")&&shellLoad)startShellRead(shellLoad);});

  function workflowPartMarkup(entry,name,title){
    const part=entry.parts?.get(name);if(!part||part.status==="ready")return "";
    const titleKey=entry.kind==="project-checks"?'workflow.view.load.'+(name==="primary"?"checkList":"checkSession"):'workflow.view.load.title.'+name;
    return `<div class="project-mode-load-status" data-workflow-load="${name}" role="${part.error?"alert":"status"}"><span>${loadStatusSpan(titleKey,title)}: ${part.error?loadErrorMarkup(part.error):loadStatusSpan('workflow.view.load.pending',"загрузка…")}</span>${part.error?` <button type="button" data-workflow-part-retry="${name}"${part.pending?" disabled":""}>${loadStatusSpan(part.pending?'workflow.view.load.requestPending':'action.retry',part.pending?"Запрос ещё выполняется":"Повторить")}</button>`:""}</div>`;
  }
  function loadErrorMarkup(error){
    const original=String(error?.message||error);
    const key=error?.code==='WORKSPACE_LOAD_TIMEOUT'?'timeout':error?.code==='WORKSPACE_LOAD_CANCELLED'?'cancelled':null;
    const caption=error?.[workspaceErrorCaption]||(key?'workflow.view.load.'+key:null);
    const text=caption?loadStatusSpan(caption,original):esc(original);
    return `<span title="${esc(original)}">${text}</span>`;
  }
  function loadStatusSpan(key,fallback){
    return '<span data-workspace-load-text="'+esc(key)+'">'+esc(fallback)+'</span>';
  }
  function localizeLoadIndicators(){
    if(!window.CanvasI18n?.getState().applied)return;
    for(const scope of [left,right,canvas,chat])for(const node of scope.querySelectorAll('[data-workspace-load-text]')){
      workflowBind(node,node.dataset.workspaceLoadText);
    }
  }
  window.CanvasI18n?.subscribe(localizeLoadIndicators);
  function renderWorkflowLoad(entry){
    if(!shellIsVisible(entry))return;
    if(entry.kind==="project-checks"){
      if(!state.checkOverview){const primary=entry.parts?.get("primary");entry.reading=Boolean(primary?.pending);renderShell(entry,primary?.error||null);return;}
      renderChecks();return;
    }
    if(!state.overview&&!state.settingsConfirmed){const primary=entry.parts?.get("primary")||entry.parts?.get("session");renderShell(entry,primary?.error||null);return;}
    renderWorkflow();
  }
  function applyWorkflowLoadIndicators(){
    const entry=shellLoad;if(!entry?.parts||!shellIsVisible(entry)||entry.kind!=="project-workflow")return;
    const settings=entry.parts.get("settings"),detail=entry.parts.get("task")||entry.parts.get("detail"),docs=entry.parts.get("documents"),channels=entry.parts.get("channels");
    if(settings?.status!=="ready"){
      const quick=left.querySelector(".project-quick-settings");if(quick)quick.innerHTML=workflowPartMarkup(entry,"settings","Настройки");
    }
    if(settings?.status==="ready"&&!state.overview){
      const controls=left.querySelector(".project-quick-content");
      if(controls){const selected=Boolean(state.settingsConfirmed?.settingsTaskId);controls.insertAdjacentHTML("afterbegin",`<p class="project-quick-note">${workflowSpan(selected?'workflow.view.load.selectedTasks':'workflow.view.load.futureTasks',selected?"Настройки выбранной задачи. Список задач загружается…":"Настройки проекта. Список задач загружается…")}</p>`);for(const element of controls.querySelectorAll("input,select,button"))element.disabled=true;}
    }
    for(const [pane,name,title]of [[right,"primary","Обзор"],[right,"task","Состояние задачи"],[canvas,"documents","Документы"]]){
      const markup=workflowPartMarkup(entry,name,title);if(markup)(pane===right?right.querySelector(".project-mode-right-scroll")||right:pane).insertAdjacentHTML("afterbegin",markup);
    }
    if(state.selectedTaskId&&detail?.status!=="ready")window.SharedChatView?.loading(chat,{kind:entry.kind});
    else if(channels?.status==="loading"&&!state.messages.length)window.SharedChatView?.loading(chat,{kind:entry.kind});
    else {window.SharedChatView?.get(chat)?.setLoading(false);const markup=workflowPartMarkup(entry,"channels","Чат");if(markup)chat.insertAdjacentHTML("afterbegin",markup);}
    localizeLoadIndicators();
  }
  async function readWorkflowPart(entry,name,operation,apply,discard=()=>{}){
    if(!shellIsVisible(entry))return null;
    const old=entry.parts.get(name);if(old?.pending)return old.promise;
    const part={pending:true,status:"loading",error:null,expired:false,timer:null,promise:null,cancel:null};entry.parts.set(name,part);
    const current=()=>shellIsVisible(entry)&&entry.parts.get(name)===part&&!part.expired;
    part.retry=()=>readWorkflowPart(entry,name,operation,apply,discard);
    renderWorkflowLoad(entry);
    const raw=Promise.resolve().then(()=>current()?operation(current,part):null);
    // An expired read cannot be reused. A late result is disposed by its original owner.
    const settled=raw.then(value=>{if(!current()){discard(value);return null;}return value;}).finally(()=>{
      part.pending=false;if((current()&&part.error)||(shellIsVisible(entry)&&part.expired))renderWorkflowLoad(entry);entry.onSettled?.();
    });
    const timeout=new Promise((_,reject)=>{
      const expire=(code,message)=>{
        if(part.pending&&part.readId)projectApi.cancelScreenRead(part.readId);
        part.expired=true;reject(Object.assign(new Error(message),{code}));
      };
      part.cancel=()=>expire('WORKSPACE_LOAD_CANCELLED',"Чтение закрыто.");
      part.timer=setTimeout(()=>expire('WORKSPACE_LOAD_TIMEOUT',"Превышено время загрузки. Другие разделы доступны."),30000);
    });
    part.promise=(async()=>{
      try{const result=await Promise.race([settled,timeout]);if(!current()||result===null)return null;part.status="ready";apply(result);renderWorkflowLoad(entry);entry.onSettled?.();return result;}
      catch(error){if(shellIsVisible(entry)&&entry.parts.get(name)===part){part.status="error";part.error=error;renderWorkflowLoad(entry);}return null;}
      finally{clearTimeout(part.timer);}
    })();return part.promise;
  }
  function readProjectScreen(sid,kind,taskId=null){
    return (_current,part)=>{
      const readId=crypto.randomUUID();part.readId=readId;
      return projectApi.screenRead(sid,{readId,kind,taskId});
    };
  }
  async function loadWorkflowView(entry){
    if(!shellIsVisible(entry)||entry.reading)return;
    entry.reading=true;entry.parts=new Map();state.workflowLoading=true;
    entry.onSettled=()=>{if(shellIsVisible(entry)&&!entry.reading&&![...entry.parts.values()].some(part=>part.pending)&&(overviewDirty||overviewNeedsDetail||overviewNeedsActivity))scheduleWorkflowRefresh({projectId:entry.binding.projectId,taskId:state.selectedTaskId});};
    const request=++state.workflowLoad,remembered={...readRoute("project-workflow"),...entry.route},sessionAtStart=state.projectSession;
    const session=await readWorkflowPart(entry,"session",async current=>{
      const opened=sessionAtStart||await projectApi.openSession(entry.binding.projectId||null,{presentationOnly:entry.route.helpPresentation===true});
      if(opened?.uninitialized)throw new Error("Внедрение ещё не открывалось для этого проекта. Обучение не создаёт основную задачу и документы: откройте инструмент самостоятельно, когда он понадобится.");
      if(!current()&&opened!==sessionAtStart){void projectApi.closeSession(opened.projectCenterSessionId).catch(()=>{});return null;}
      return opened;
    },value=>{state.projectSession=value;state.catalog={items:[{projectId:value.projectId}],loaded:false};},value=>{
      if(value&&value!==sessionAtStart)void projectApi.closeSession(value.projectCenterSessionId).catch(()=>{});
    });
    if(!session||!shellIsVisible(entry)){
      entry.reading=false;
      const part=entry.parts.get("session");
      if(part)part.retry=()=>loadWorkflowView(entry);
      if(shellIsVisible(entry)){
        state.workflowLoading=false;
        renderShell(entry,part?.error||null);
      }
      return;
    }
    const sid=session.projectCenterSessionId;
    state.executionContext=null;
    const execution=readWorkflowPart(entry,"execution",()=>refreshWorkflowExecution(sid),()=>{});
    const applySettings=value=>{state.settingsConfirmed=value;if(!settingsDialog.open)state.settingsDraft=value;};
    const initialTask=remembered.taskId||null;
    let settings=readWorkflowPart(entry,"settings",readProjectScreen(sid,"settings",initialTask),applySettings);
    const overview=await readWorkflowPart(entry,"primary",readProjectScreen(sid,"overview"),value=>{state.overview=value;});
    if(!overview||!shellIsVisible(entry)){
      if(shellIsVisible(entry)){
        entry.reading=false;state.workflowLoading=false;
        const part=entry.parts.get("primary");
        if(part)part.retry=()=>loadWorkflowView(entry);
      }
      return;
    }
    const detail=readWorkflowPart(entry,"detail",async current=>{
      let removed=null;
      if(remembered.taskId&&!overview.tasks.some(item=>item.taskId===remembered.taskId)){const trash=await projectApi.trash(sid);if(!current())return null;removed=trash.tasks?.find(item=>item.taskId===remembered.taskId)||null;if(removed){trashOpen=true;trashTasks=trash.tasks;}}
      const taskId=remembered.taskId&&(overview.tasks.some(item=>item.taskId===remembered.taskId)||removed)?remembered.taskId:overview.tasks[0]?.taskId||null;
      if(taskId!==initialTask){
        const previous=entry.parts.get("settings");previous?.cancel?.();entry.parts.delete("settings");
        settings=readWorkflowPart(entry,"settings",readProjectScreen(sid,"settings",taskId),applySettings);
      }
      return {taskId};
    },value=>{
      state.selectedTaskId=value.taskId;
      state.chatChannel=["advisor","thinker"].includes(remembered.channel)?remembered.channel:state.chatChannel;
      state.nextTransferRoute=["PROJECT","DIRECT"].includes(remembered.nextTransferRoute)?remembered.nextTransferRoute:state.nextTransferRoute;
      void readWorkflowPart(entry,"task",()=>value.taskId?projectApi.detail(sid,value.taskId):Promise.resolve(null),detail=>{state.detail=detail;});
      void readWorkflowPart(entry,"documents",value.taskId?readProjectScreen(sid,"documents",value.taskId):()=>Promise.resolve({items:[]}),docs=>{
        state.documents=docs.items||[];state.selectedDocumentId=remembered.documentId&&state.documents.some(doc=>doc.documentId===remembered.documentId)?remembered.documentId:state.documents[0]?.documentId||null;
        if(state.editingDocumentId&&!state.documents.some(doc=>doc.documentId===state.editingDocumentId&&documentDrafts.has(documentDraftKey(session.projectId,value.taskId,doc.documentId))))state.editingDocumentId=null;
      });
      void readWorkflowPart(entry,"channels",value.taskId?readProjectScreen(sid,"channels",value.taskId):()=>Promise.resolve({items:[]}),channels=>{state.messages=channels.items||[];});
    });
    await Promise.all([settings,detail,execution]);
    if(shellIsVisible(entry)){
      await Promise.all([...entry.parts.values()].map(part=>part.promise));
      if(shellIsVisible(entry)&&request===state.workflowLoad){entry.reading=false;state.workflowLoading=false;persist();entry.onSettled();if(rightTab==="chats")void workflowWorkers.open();}
    }
  }
  for(const pane of [left,right,canvas,chat])pane.addEventListener("click",event=>{
    const name=event.target.closest("[data-workflow-part-retry]")?.dataset.workflowPartRetry;if(!name||!shellLoad)return;
    event.stopImmediatePropagation();void shellLoad.parts?.get(name)?.retry?.();
  },true);

  async function loadWorkflow(route={}){
    if(state.kind!=="project-workflow")return;
    if(!projectApi)throw workspaceError("workflow.view.error.workflowBackendUnavailable","Проектный контур недоступен.");
    rememberDocumentDraft();rememberAcceptanceDraft();rememberComposer();
    if(shellLoad){shellLoad.retired=true;clearTimeout(shellLoad.timer);for(const part of shellLoad.parts?.values()||[]){clearTimeout(part.timer);part.cancel?.();}}
    const targetChanged=route.taskId&&route.taskId!==state.selectedTaskId;
    if(targetChanged){workflowExplicitNewProject=null;workflowWorkers.close();state.detail=null;state.settingsConfirmed=null;state.settingsDraft=null;state.documents=[];state.messages=[];state.selectedTaskId=route.taskId;state.selectedDocumentId=null;state.editingDocumentId=null;}
    const entry={kind:"project-workflow",route:{...route},owner:viewOwner,binding:{...(window.desktopAPI?.workspace?.binding?.()||{})},reading:false,retired:false};
    shellLoad=entry;return loadWorkflowView(entry);
  }
  const navigationDocument=doc=>`<button type="button" class="${doc.documentId===state.selectedDocumentId?"active":""}" data-project-document="${esc(doc.documentId)}" title="${esc(documentInfo(doc)[1])}"><strong>${esc(documentInfo(doc)[0])}</strong><span>${doc.available===false?"Пока не заполнен":esc(documentInfo(doc)[1])}</span></button>`;

  const chatDrafts=new Map(),chatPending=new Map(),documentScrollPositions=new Map();
  let creatingWorkflowTask=false,workflowSidebarScope=null,workflowDraftScroll=null,workflowExplicitNewProject=null;
  const workflowTaskCreations=new Set(),workflowNewDrafts=new Map();
  const workflowNewDraft=()=>{const key=state.projectSession?.projectId||"";if(!workflowNewDrafts.has(key))workflowNewDrafts.set(key,{title:"",route:"PROJECT"});return workflowNewDrafts.get(key);};
  let workflowTaskQuery="",workflowTaskFilter="all",workflowTaskFilterProject=null;
  async function createWorkflowTask(){
    const session=state.projectSession,binding={...(window.desktopAPI?.workspace?.binding?.()||{})},capturedOwner=viewOwner,draft=workflowNewDraft();
    if(workflowTaskCreations.has(session?.projectCenterSessionId)||state.kind!=="project-workflow"||!session||!projectApi?.createTaskDraft)return;
    workflowTaskCreations.add(session.projectCenterSessionId);creatingWorkflowTask=true;rememberComposer();renderWorkflow();
    const storageKey=`vsc-workflow-create:${session.projectId}`;
    try{
      await futureSettingsSave;
      if(viewOwner!==capturedOwner||state.projectSession?.projectCenterSessionId!==session.projectCenterSessionId)return;
      let request;try{request=JSON.parse(localStorage.getItem(storageKey)||"null");}catch(_){}
      if(!request?.commandId){const settings=await projectApi.settings(session.projectCenterSessionId);request={commandId:crypto.randomUUID(),title:draft.title.trim()||"Новая задача",expectedSettingsRevision:settings.projectSettingsRevision};localStorage.setItem(storageKey,JSON.stringify(request));}
      const created=await projectApi.createTaskDraft(session.projectCenterSessionId,request);
      localStorage.removeItem(storageKey);if((draft.title.trim()||"Новая задача")===request.title)draft.title="";
      const current=window.desktopAPI?.workspace?.binding?.();
      if(state.kind!=="project-workflow"||viewOwner!==capturedOwner||host.activeOwner!==capturedOwner||current?.projectId!==binding.projectId||current?.contextEpoch!==binding.contextEpoch)return;
      state.chatChannel="advisor";await loadWorkflow({taskId:created.taskId,channel:"advisor"});state.nextTransferRoute=draft.route;persist();window.SidebarPanels.select(left,"tasks");syncWorkflowDraftView();
    }catch(error){if(["PROJECT_CENTER_REVISION_CONFLICT","PROJECT_STORE_REVISION_CONFLICT","PROJECT_CENTER_COMMAND_CONFLICT"].includes(error?.code))localStorage.removeItem(storageKey);if(viewOwner===capturedOwner)showUiError(error?.message,"taskCreate","Новая задача не создана.");}
    finally{workflowTaskCreations.delete(session.projectCenterSessionId);creatingWorkflowTask=workflowTaskCreations.has(state.projectSession?.projectCenterSessionId);if(viewOwner===capturedOwner&&state.kind==="project-workflow")renderWorkflow();}
  }
  let workflowExecutionReadSequence=0;
  async function refreshWorkflowExecution(sessionId=state.projectSession?.projectCenterSessionId){
    if(!sessionId||!projectApi.executionContext)return null;
    const serial=++workflowExecutionReadSequence,owner=viewOwner;
    let value;
    try{value=await projectApi.executionContext(sessionId);}catch(error){value=null;}
    if(serial===workflowExecutionReadSequence&&viewOwner===owner&&state.kind==='project-workflow'&&state.projectSession?.projectCenterSessionId===sessionId){
      state.executionContext=value;window.SharedChatView?.get(chat)?.setExecution(workflowExecutionView(value));
    }
    return value;
  }
  function workflowExecutionView(value=state.executionContext){
    if(!value||value.status!=="available")return null;
    const run=value.run,control=run.control;
    return {...value,ownerId:run.runId,state:control.state,title:`Внедрение · ${control.label}`,
      activeAction:control.state==="PAUSED"?(value.executionControl?.action==="INTERRUPT_NOW"?'interrupt':'pause'):null,
      pendingAction:control.state==="RESUMING"?'continue':control.state==="STOPPING"?'interrupt':control.state==="PAUSE_PENDING"?'pause':null};
  }
  async function workflowExecutionCommand(action,captured){
    const session=state.projectSession,owner=viewOwner,binding={...(window.desktopAPI?.workspace?.binding?.()||{})};
    if(!session||!captured?.context||!captured.allowedActions?.includes(action))return;
    let request={commandId:'execution-'+crypto.randomUUID(),taskId:captured.context.taskId,runId:captured.context.runId,contextRevision:captured.context.revision,
      expectedStateRevision:captured.run.stateRevision,expectedControlRevision:captured.executionControl?.revision||0,action:{continue:'CONTINUE',pause:'PAUSE_BOUNDARY',interrupt:'INTERRUPT_NOW'}[action]};
    const deliveryKey='canvas:workflow-execution-delivery:'+session.projectId;
    try{const saved=JSON.parse(localStorage.getItem(deliveryKey)||'null');if(saved?.action===request.action&&saved.runId===request.runId&&saved.contextRevision===request.contextRevision)request=saved;}catch{}
    localStorage.setItem(deliveryKey,JSON.stringify(request));
    const current=()=>viewOwner===owner&&state.kind==='project-workflow'&&state.projectSession?.projectCenterSessionId===session.projectCenterSessionId&&window.desktopAPI?.workspace?.binding?.().contextEpoch===binding.contextEpoch;
    try{await projectApi.controlExecution(session.projectCenterSessionId,request);if(JSON.parse(localStorage.getItem(deliveryKey)||'null')?.commandId===request.commandId)localStorage.removeItem(deliveryKey);}
    catch(error){if(['PROJECT_STORE_REVISION_CONFLICT','PROJECT_EXECUTION_CONTROL_CONFLICT','PROJECT_EXECUTION_COMMAND_CONFLICT','PROJECT_EXECUTION_CONTEXT_MISMATCH'].includes(error?.code)&&JSON.parse(localStorage.getItem(deliveryKey)||'null')?.commandId===request.commandId)localStorage.removeItem(deliveryKey);throw error;}
    finally{
      // A rejected CAS is refreshed, never retried as a new user decision.
      if(current())await refreshWorkflowExecution(session.projectCenterSessionId);
    }
  }
  let workflowMaterialPreview=null;
  function previewWorkflowMaterial(file){
    const session=state.projectSession,taskId=state.selectedTaskId,channel=state.chatChannel,owner=viewOwner,binding={...(window.desktopAPI?.workspace?.binding?.()||{})};if(!session||!taskId||!projectApi?.readChatMaterial||!window.SharedChatMaterials?.preview)return;
    const valid=()=>state.kind==='project-workflow'&&viewOwner===owner&&state.projectSession?.projectCenterSessionId===session.projectCenterSessionId&&state.selectedTaskId===taskId&&state.chatChannel===channel&&window.desktopAPI?.workspace?.binding?.().projectId===binding.projectId&&window.desktopAPI?.workspace?.binding?.().contextEpoch===binding.contextEpoch;
    if(!valid())return;workflowMaterialPreview?.close();workflowMaterialPreview=window.SharedChatMaterials.preview({title:file.name,...(file.transferSettings?{displayTitle:'Настройки при передаче',caption:'transferSettings'}:file.name==='HISTORY.md'?{displayTitle:'История обсуждения',caption:'history'}:{}),valid,readPage:offset=>projectApi.readChatMaterial(session.projectCenterSessionId,taskId,{channel,name:file.name,contentHash:file.contentHash,offset})});
  }
  function materialCaption(node,part,args={},attribute=null){
    window.CanvasI18n?.bind(node,'chat.material.'+part,{args,attribute});
  }
  function workflowDeliveredMaterialLibrary(){
    const list=document.createElement('div');list.className='project-chat-materials';list.dataset.projectDeliveredMaterials='';const files=new Map();let partial=false;
    for(const message of state.messages||[])if(message.channel===state.chatChannel){const attachments=message.metadata?.attachments;if(attachments!==undefined&&!Array.isArray(attachments)){partial=true;continue;}for(const file of [...(attachments||[]),...(message.metadata?.transferSettingsFile?[{...message.metadata.transferSettingsFile,transferSettings:true}]:[])])if(typeof file?.name==='string'&&typeof file.snapshotPath==='string'){files.delete(file.snapshotPath);files.set(file.snapshotPath,file);}else partial=true;}
    const latest=[...files.values()].slice(-60);
    for(const file of latest){const readable=Boolean(projectApi?.readChatMaterial&&window.SharedChatMaterials?.preview&&/^sha256:[a-f0-9]{64}$/.test(file.contentHash||'')),label=document.createElement(readable?'button':'span');label.className='project-chat-material';label.dataset.projectDeliveredMaterial=file.name;label.textContent=file.transferSettings?'Настройки при передаче':file.name==='HISTORY.md'?'История обсуждения':file.name;label.title=file.name==='HISTORY.md'?'HISTORY.md · сохранённые сообщения исходного чата':'Принятый материал этого разговора';if(readable){label.type='button';label.title+=' · посмотреть';label.onclick=()=>previewWorkflowMaterial(file);}
      if(file.transferSettings)materialCaption(label,'transferSettings');
      else if(file.name==='HISTORY.md')materialCaption(label,'history');
      materialCaption(label,readable?(file.name==='HISTORY.md'?'historyOpen':'deliveredOpen'):(file.name==='HISTORY.md'?'historyTitle':'deliveredTitle'),{},'title');
      list.append(label);
    }
    if(files.size>latest.length){const note=document.createElement('small');note.textContent=`Показаны последние ${latest.length} из ${files.size} материалов; остальные — в истории разговора.`;list.append(note);materialCaption(note,'recent',{visible:latest.length,total:files.size});}if(partial){const note=document.createElement('small');note.textContent='Часть материалов разговора не подтверждена.';list.append(note);materialCaption(note,'partial');}list.hidden=!files.size&&!partial;return list;
  }
  function mountWorkflowComposer(){
    const form=chat.querySelector("[data-project-chat-form]"),shared=window.SharedChatView;if(!form||!shared)return;
    const pick=selector=>form.querySelector(selector),roles=pick(".project-channel-switch"),action=pick(".project-launch-capsule"),materials=pick("[data-project-attachments]"),documents=pick(".project-chat-document-library");
    const select=document.createElement("select");select.className="shared-chat-task-selector";select.setAttribute("aria-label","Задача Внедрения");select.title="Выбрать обсуждаемую задачу";
    if(!state.selectedTaskId)select.add(new Option("Выберите задачу",""));
    for(const task of state.overview?.tasks||[])if(task.recordStatus==="ACTIVE")select.add(new Option(task.title,task.taskId,undefined,task.taskId===state.selectedTaskId));
    const capturedProject=state.projectSession?.projectId;select.onchange=()=>{if(state.kind==="project-workflow"&&state.projectSession?.projectId===capturedProject&&select.value)void loadWorkflow({taskId:select.value});};
    const create=document.createElement("button");create.type="button";create.dataset.projectOpenNew="";create.textContent=creatingWorkflowTask?"…":"＋";create.title="Новая задача Внедрения";create.setAttribute("aria-label",create.title);create.disabled=creatingWorkflowTask;
    let localStop=pick("[data-project-local-stop]");if(!localStop){localStop=document.createElement("button");localStop.type="button";localStop.dataset.projectLocalStop="";localStop.title="Остановить ответ этого чата";localStop.hidden=!chatPending.has(currentComposerKey());form.append(localStop);}
    shared.mount({root:chat,shell:chat,history:chat.querySelector('.project-mode-chat-history'),form,input:form.elements.message,key:currentComposerKey(),kind:"project-workflow",roleClass:"project-mode-chat-head",roles,actions:action,attach:pick("[data-project-attach]"),voice:pick("[data-project-voice]"),cancel:pick("[data-project-voice-cancel]"),retry:pick("[data-project-voice-retry]"),voiceStatus:pick("[data-project-voice-status]"),send:pick('[type="submit"]'),localStop,materials:[materials,workflowDeliveredMaterialLibrary(),documents],footerLeft:[select,create],execution:workflowExecutionView(),onExecution:workflowExecutionCommand,onEnter:()=>form.requestSubmit(),onError:error=>showUiError(error.message)});
    form.hidden=false;
  }
  let lastFocusedDocument=null;
  const documentBody=doc=>{const content=String(doc.content||""),match=content.match(/^# ([^\r\n]+)\r?\n/u),normalize=value=>String(value).replace(/_/g," ").trim().toLocaleLowerCase();return match&&[doc.title,documentInfo(doc,{localized:false})[0]].some(title=>title&&normalize(title)===normalize(match[1]))?content.slice(match[0].length).trimStart():content;};
  let composerKey=null,voiceController=null;
  const currentComposerKey=()=>[state.projectSession?.projectId,state.selectedTaskId,state.chatChannel].join(":");
  function rememberComposer(){
    const form=chat.querySelector("[data-project-chat-form]");
    if(form&&composerKey){const draft=chatDrafts.get(composerKey)||{attachments:[]};draft.message=form.elements.message.value;chatDrafts.set(composerKey,draft);}
    return form;
  }
  function renderChatMaterials(){
    const strip=chat.querySelector("[data-project-attachments]"),draft=chatDrafts.get(currentComposerKey());
    if(!strip)return;
    const attachments=draft?.attachments||[];
    strip.innerHTML=attachments.map((item,index)=>'<span class="project-chat-material" title="'+esc(item.sourcePath)+'">'+esc(item.name)+'<button type="button" data-project-remove-attachment="'+index+'" aria-label="Убрать файл '+esc(item.name)+'">×</button></span>').join("");
    for(const button of strip.querySelectorAll('[data-project-remove-attachment]')){
      materialCaption(button,'remove',{name:attachments[Number(button.dataset.projectRemoveAttachment)].name},'aria-label');
    }
  }
  async function chooseChatMaterials(){
    const key=currentComposerKey(),files=await window.desktopAPI.chooseFiles();
    const draft=chatDrafts.get(key)||{message:"",attachments:[]};
    for(const file of files||[])if(!draft.attachments.some(item=>item.sourcePath===file.sourcePath))draft.attachments.push(file);
    chatDrafts.set(key,draft);if(key===currentComposerKey())renderChatMaterials();
  }
  function attachComposer(previous,key){
    const fresh=chat.querySelector("[data-project-chat-form]");
    if(previous&&composerKey===key&&fresh){
      const head=previous.querySelector(".project-mode-chat-head");
      head?.replaceWith(fresh.querySelector(".project-mode-chat-head"));
      fresh.replaceWith(previous);
    }else{
      void voiceController?.destroy();voiceController=null;composerKey=key;
      const input=fresh?.elements.message,draft=chatDrafts.get(key)||{message:"",attachments:[]};
      chatDrafts.set(key,draft);
      if(input){input.value=draft.message||"";voiceController=window.VoiceRecorder?.attach({button:fresh.querySelector("[data-project-voice]"),cancelButton:fresh.querySelector("[data-project-voice-cancel]"),retryButton:fresh.querySelector("[data-project-voice-retry]"),status:fresh.querySelector("[data-project-voice-status]"),input});}
    }
    renderChatMaterials();syncComposerState();
  }
  function syncComposerState(){
    const form=chat.querySelector("[data-project-chat-form]");if(!form)return;
    const local=form.querySelector("[data-project-local-stop]"),pendingReply=chatPending.get(currentComposerKey());if(local){local.hidden=!pendingReply;local.disabled=Boolean(pendingReply?.stopping||pendingReply&&!pendingReply.nativeReady);}
    const pending=chatPending.has(currentComposerKey()),disabled=pending||state.detail?.task?.recordStatus!=="ACTIVE"||(state.chatChannel==="thinker"&&!state.detail?.run);
    if(pending)form.setAttribute("aria-busy","true");else form.removeAttribute("aria-busy");
    form.elements.message.disabled=disabled;form.querySelector('[type="submit"]').disabled=disabled;form.querySelector("[data-project-voice]").disabled=disabled;
    form.querySelectorAll("[data-project-attach],[data-project-remove-attachment]").forEach(button=>button.disabled=pending);
    const transfer=form.querySelector('[data-project-workflow-action="transfer"]'),preview=state.detail?.launchPreview,advisorKey=[state.projectSession?.projectId,state.selectedTaskId,"advisor"].join(":");
    if(transfer)transfer.disabled=state.busy||Boolean(preview&&!preview.canStart)||chatPending.has(advisorKey);
  }

  function rememberCapsuleView(){
    const group=left.querySelector("[data-project-task-group]");
    if(!group)return;
    capsulesOpen=group.open;
    capsuleScroll=group.querySelector("[data-project-capsule-list]")?.scrollTop||0;
    for(const item of group.querySelectorAll("[data-project-capsule-details]")){
      const key=capsuleKey(state.projectSession?.projectId,item.dataset.projectCapsuleDetails);
      if(item.open)capsuleExpanded.add(key);
      else capsuleExpanded.delete(key);
    }
  }
  function capsuleIsOpen(projectId,taskId){
    const key=capsuleKey(projectId,taskId);
    if(capsuleExpanded.has(key))return true;
    try{if(localStorage.getItem(`vsc-project-capsule-open:${key}`)==="true"){capsuleExpanded.add(key);return true;}}catch(_){}
    return false;
  }

  function workflowTaskFiltersMarkup(){
    if(workflowTaskFilterProject!==state.projectSession?.projectId){workflowTaskFilterProject=state.projectSession?.projectId;workflowTaskQuery='';workflowTaskFilter='all';}
    return '<div class="workflow-task-filters"><input type="search" data-workflow-task-query aria-label="Поиск задач" placeholder="Поиск задач…" value="'+esc(workflowTaskQuery)+'"><div>'+[['all','Все'],['active','В работе'],['completed','Завершены']].map(([value,title])=>'<button type="button" data-workflow-task-filter="'+value+'" aria-pressed="'+(workflowTaskFilter===value)+'">'+workflowSpan('workflow.view.filter.'+value,title)+' <span data-workflow-task-count="'+value+'"></span></button>').join('')+'</div></div>';
  }
  function updateWorkflowTaskCounts(){
    const tasks=(state.overview?.tasks||[]).filter(item=>item.recordStatus==='ACTIVE'),completed=tasks.filter(item=>item.run?.status==='COMPLETED').length,counts={all:tasks.length,active:tasks.length-completed,completed};
    for(const node of left.querySelectorAll('[data-workflow-task-count]'))node.textContent=counts[node.dataset.workflowTaskCount];
    for(const button of left.querySelectorAll('[data-workflow-task-filter]'))button.setAttribute('aria-pressed',String(button.dataset.workflowTaskFilter===workflowTaskFilter));
  }
  function syncWorkflowDraftView(){
    const draft=state.kind==='project-workflow'&&left.querySelector('[data-sidebar-tab="new"]')?.getAttribute('aria-selected')==='true';
    host.app.dataset.workflowDraftView=String(draft);chat.inert=draft;
    for(const button of right.querySelectorAll('[data-project-right-tab]'))button.disabled=draft;
    const title=right.querySelector('[data-workflow-draft-title]');if(title)title.textContent=workflowNewDraft().title.trim()||(window.CanvasI18n?.getState().applied?window.CanvasI18n.t('nav.newTask'):'Новая задача');
    const key=state.projectSession?.projectId+':'+state.selectedTaskId;
    if(draft){if(!workflowDraftScroll||workflowDraftScroll.key!==key)workflowDraftScroll={key,x:canvas.scrollLeft,y:canvas.scrollTop};canvas.scrollLeft=0;canvas.scrollTop=0;}
    else if(workflowDraftScroll){if(workflowDraftScroll.key===key){canvas.scrollLeft=workflowDraftScroll.x;canvas.scrollTop=workflowDraftScroll.y;}workflowDraftScroll=null;}
    updateWorkflowTaskCounts();
  }
  left.addEventListener('click',event=>{
    if(state.kind!=='project-workflow')return;
    const filter=event.target.closest('[data-workflow-task-filter]');if(filter){workflowTaskFilter=filter.dataset.workflowTaskFilter;renderCapsulesOnly();return;}
    if(event.target.closest('[data-sidebar-tab]')){workflowExplicitNewProject=event.target.closest('[data-sidebar-tab]').dataset.sidebarTab==='new'?state.projectSession?.projectId:null;syncWorkflowDraftView();if(host.app.dataset.workflowDraftView==="true")workflowWorkers.close();else if(rightTab==="chats")void workflowWorkers.open();}
  });
  left.addEventListener('input',event=>{
    if(state.kind!=='project-workflow')return;
    if(event.target.matches('[data-project-new-title]')){workflowNewDraft().title=event.target.value;syncWorkflowDraftView();}
    if(event.target.matches('[data-workflow-task-query]')){workflowTaskQuery=event.target.value;renderCapsulesOnly();}
  });

  function capsuleMarkup(){
    const tasks=(state.overview?.tasks||[]).filter(item=>item.recordStatus==="ACTIVE").filter(item=>workflowTaskFilter==="all"||((item.run?.status==="COMPLETED")===(workflowTaskFilter==="completed"))).filter(item=>!workflowTaskQuery||String(item.title||"").toLocaleLowerCase().includes(workflowTaskQuery.toLocaleLowerCase()));
    const running=tasks.filter(item=>item.run?.control?.state==="RUNNING").length;
    const waiting=tasks.filter(item=>item.run?.control?.state==="WAITING").length;
    const paused=tasks.filter(item=>["PAUSED","STOPPED","STOPPING","RESUMING"].includes(item.run?.control?.state)).length;
    const attention=tasks.filter(item=>item.run?.status==="NEEDS_ATTENTION").length;
    const rows=tasks.map(task=>{
      const run=task.run,pending=capsulePending.get(capsuleCommandKey(state.projectSession?.projectId,task.taskId,run?.runId)),control=run?.control;
      const held=Boolean(run?.controlIntent),status=navigationTarget===task.taskId?"Открываем…":pending?.label||(state.workflowReadError?"Состояние недоступно":null)||control?.label||(!run?"Готова к запуску":label(run.status));
      const primary=!run?"TRANSFER_TO_WORK":control?.canResume?"RESUME_RUN":control?.canPause?"PAUSE_RUN":null;
      const primaryTitle=primary==="TRANSFER_TO_WORK"?"Запустить":primary==="RESUME_RUN"?"Продолжить":"Пауза";
      const canStop=Boolean(control?.canStop);
      const tone=!run?"ready":["STOPPED","STOPPING"].includes(control?.state)?"stopping":control?.state==="PAUSED"?"paused":control?.state==="NEEDS_ATTENTION"?"attention":control?.state==="RUNNING"?"running":"waiting";
      const shortStatus=status;
      return `<article class="project-task-capsule${task.taskId===state.selectedTaskId?" selected":""}" data-project-capsule="${esc(task.taskId)}" data-capsule-tone="${tone}"><div class="project-task-capsule-row"><div class="project-task-capsule-title"><strong title="${esc(task.title)}">${esc(task.title)}</strong><small title="${esc(status)}">${esc(shortStatus)}</small></div><div class="project-task-capsule-actions"><button type="button" data-project-capsule-action="go" data-project-capsule-task="${esc(task.taskId)}" title="Перейти в задачу" aria-label="Перейти: ${esc(task.title)}">↗</button><button type="button" data-project-capsule-action="primary" data-project-capsule-task="${esc(task.taskId)}" data-project-capsule-command="${esc(primary||"")}" title="${esc(primaryTitle)}" aria-label="${esc(primaryTitle)}: ${esc(task.title)}"${!primary||pending?.label?" disabled":""}>${primary==="TRANSFER_TO_WORK"?"▶":primary==="RESUME_RUN"?"↻":"Ⅱ"}</button><button type="button" data-project-capsule-action="stop" data-project-capsule-task="${esc(task.taskId)}" title="Остановить" aria-label="Остановить: ${esc(task.title)}"${!canStop||pending?.label?" disabled":""}>■</button></div></div><details data-project-capsule-details="${esc(task.taskId)}"${capsuleIsOpen(state.projectSession?.projectId,task.taskId)?" open":""}><summary title="Подробнее о задаче" aria-label="Подробнее: ${esc(task.title)}">▸</summary><div class="project-task-capsule-meta"><strong>${esc(task.title)}</strong><span>${workflowEnumSpan(run?.stage||"DISCUSSION")} · ${workflowStatusKey(task,pending)?workflowSpan(workflowStatusKey(task,pending),status):esc(status)}</span><time title="Создана" data-workflow-time="created">${esc(run?.createdAt||"")}</time><time title="Последнее обновление" data-workflow-time="updated">${esc(run?.updatedAt||"")}</time>${run?.incidentKind?`<span>${esc(run.incidentKind)}</span>`:""}${run?.status==="NEEDS_ATTENTION"&&!held?`<button type="button" data-project-capsule-action="pause" data-project-capsule-task="${esc(task.taskId)}">${workflowSpan("workflow.view.pause","Пауза")}</button>`:""}<button type="button" data-project-capsule-action="delete" data-project-capsule-task="${esc(task.taskId)}">${workflowSpan("workflow.view.deleteTask","Удалить задачу")}</button></div></details>${pending?.error||control?.error?`<small class="project-task-capsule-error" role="alert">${commandOutcomeMarkup(pending?.error||control.error,pending?.caption)}</small>`:""}</article>`;
    }).join("");
    const counts=state.workflowReadError?"Нет свежих данных":`${running} в работе · ${waiting} ждут · ${paused} на паузе${attention?` · ${attention} требуют внимания`:""}`;
    return `<details class="project-task-group" data-project-task-group${capsulesOpen?" open":""}><summary><strong>${workflowSpan('workflow.view.tasksTitle','Задачи внедрения')}</strong><span>${state.workflowReadError?workflowSpan('workflow.view.noFreshData',counts):workflowSpan('workflow.view.'+(attention?'taskCountsAttention':'taskCounts'),counts,{running,waiting,paused,attention})}</span></summary><div class="project-task-capsule-list" data-project-capsule-list>${rows||'<p class="project-mode-empty">'+workflowSpan('workflow.view.noTasks','Задачи не найдены.')+'</p>'}</div></details>`;
  }
  function trashMarkup(){return `<div class="project-header-trash" data-project-trash-host><button type="button" data-project-trash-toggle title="Корзина задач" aria-label="Корзина задач" aria-expanded="${trashOpen}">Корзина</button>${trashOpen?`<div class="project-task-trash">${trashTasks.map(item=>`<div class="project-task-trash-row"><span>${esc(item.title)} · ${workflowSpan("workflow.view."+(item.recordStatus==="DELETING"?"stopping":"inTrash"),item.recordStatus==="DELETING"?"Останавливается":"В корзине")}</span><button type="button" data-project-trash-open="${esc(item.taskId)}">${workflowSpan("workflow.view.open","Открыть")}</button>${item.recordStatus==="TOMBSTONED"?`<button type="button" data-project-trash-restore="${esc(item.taskId)}">${workflowSpan("workflow.view.restore","Восстановить")}</button>`:""}</div>`).join("")||'<small>'+workflowSpan('workflow.view.trashEmpty','Корзина пуста')+'</small>'}</div>`:""}</div>`;}
  function renderTrashOnly(){const host=left.querySelector("[data-project-trash-host]");if(host)host.outerHTML=trashMarkup();localizeWorkflowView();}
  function activityStageName(stage){
    if(stage!=="VERIFICATION_PLAN_CHECKS")return label(stage);
    const i18n=window.CanvasI18n;
    return i18n?.getState().applied?i18n.t('workflow.progress.programChecks'):"Проверка по программе";
  }
  function workflowMessageBody(item){
    const handoff=window.SharedChatPresentation?.handoffNotice(item);
    if(handoff)return '<p data-workflow-handoff-notice="'+handoff+'">'+esc(item.text)+'</p>';
    const action=item.metadata?.action;
    if(item.role==='system'&&item.metadata?.acceptanceCommandId&&item.metadata?.acceptanceId){
      if(action==='passed'&&item.text==='Пользователь подтвердил проверку.')return '<p data-workflow-native-notice="userPassed">'+esc(item.text)+'</p>';
      if(action==='skipped'&&item.text==='Пользователь пропустил проверку.')return '<p data-workflow-native-notice="userSkipped">'+esc(item.text)+'</p>';
    }
    return markdown(item.text);
  }
  function activityFuture(run){
    if(run.status==="COMPLETED")return [];
    const stages=["SOURCE_IDEA_CHECK","TECH","PLAN","EXECUTION","VERIFICATION_PLAN_CHECKS","FINAL_CHECKS"],index=stages.indexOf(run.stage);
    return stages.slice(index+1).filter(stage=>stage!=="PLAN"||run.settings?.planningMode==="generate").filter(stage=>stage!=="VERIFICATION_PLAN_CHECKS"||run.settings?.verificationPlanEnabled).filter(stage=>stage!=="FINAL_CHECKS"||run.settings?.finalVerificationEnabled);
  }
  const workflowProgressFallbacks={"heading":"Ход задачи","unconfirmed":"Последние данные не подтверждают текущее выполнение. Пауза и стоп доступны в списке задач.","current.done":"Работа завершена","current.question":"Ожидает ответа пользователя","current.incident":"Требуется решение по ошибке","current.stopped":"Остановлено на: {title}","current.before":"Остановлено перед следующим шагом","current.next":"Готовится следующий шаг","current.trash":"Задача в корзине","current.ready":"Готова к запуску","specPreparation":"Подготовка SPEC","programChecks":"Проверка по программе","discussionReady":"Обсуждение · готова к запуску","headline":"{stage} · {current}","badge.pause":"пауза","badge.stop":"стоп","badge.wait":"ждёт","badge.now":"сейчас","badge.before":"ранее","badge.next":"дальше","badge.done":"готово","wait.CAPACITY":"Ожидает модель","wait.TRANSPORT":"Ожидает связь","wait.BASELINE":"Ожидает доступ к файлам","wait.DEPENDENCY":"Ждёт предыдущий шаг","wait.USER":"Ожидает ответа","wait.BLOCKED":"Требуется решение","wait.RECOVERY":"Восстановление","interrupted":"Прервано","work":"Текущая работа","notStarted":"ещё не запускалась","workAttempt":"попытка работы №{count}","checkSweep":"проход проверки №{count}","accepted":"{count} из {total} приняты","unit.accepted":"Принята","unit.checking":"Проверяется","unit.preparing":"Готовится","sweep":"проход №{count}","executionCount":"Работ внедрения завершено: {count}","checkCount":"Проверок завершено: {count}","issueCount":"Открытых замечаний: {count}","completedCount":"{count} завершено","revisedCount":"{count} с доработкой","sequence":"Последовательность этапов","routeHint":"Маршрут построен по настройкам этого запуска. Следующие этапы могут измениться после исправлений.","notLaunched":"Задача ещё не запущена.","choose":"Выберите задачу","history.loading":"Загружается история…","history.empty":"Пока нет записей","history.newer":"К новым записям","history.earlier":"Показать более ранние","history.fileCount":"Файлы · {count}","history.current":"Текущий","history.version":"Версия","history.filter":"Фильтр истории","history.density":"Насыщенность истории","history.densityHint":"Главное: итоги и ошибки; Ход: плюс сообщения; Подробно: плюс файлы","history.level.key":"Главное","history.level.work":"Ход","history.level.all":"Подробно","history.type.all":"Все","history.type.message":"Сообщения","history.type.file":"Файлы","history.type.check":"Проверки","history.type.error":"Ошибки","history.entry.message":"Сообщение","history.entry.file":"Файлы","history.entry.check":"Проверка","history.entry.error":"Ошибка","history.entry.control":"Состояние","history.entry.note":"Заметка","history.entry.event":"Событие","history.caption":"История · {count}","question.heading":"Сейчас решаем","question.pros":"Плюсы:","question.cons":"Минусы:","question.consequences":"Последствия:","question.recommendation":"Рекомендация AI:","question.answer":"Свой ответ","question.submit":"Ответить","question.waiting":"Мыслитель ждёт решения","question.location":"Полный вопрос и ответ находятся в канале Мыслителя.","question.open":"Открыть вопрос","acceptance.heading":"Проверка пользователем · {count} из {total}","acceptance.action":"Что сделать","acceptance.expected":"Что должно быть","acceptance.passed":"Прошло","acceptance.skip":"Пропустить","acceptance.comment":"Если нужно исправление — напишите замечание","acceptance.send":"Передать замечание","issues.heading":"Открытые замечания · {count}","incident.heading":"Требуется внимание","incident.recovery":"Выполнение остановилось из-за ошибки Codex. Проверьте выбранный аккаунт и нажмите «Продолжить».","result.heading":"Результат принят","result.revision":"Версия результата","result.completed":"Завершено","result.limitations":"Ограничения","result.none":"нет"};
  function progressSpan(key,args={}){const fallback=workflowProgressFallbacks[key];if(!fallback)throw Error('Unknown workflow progress text '+key);return workflowSpan('workflow.progress.'+key,fallback.replace(/\{(\w+)\}/g,(_,name)=>String(args[name]??'')),args);}
  function roleSpan(role){return Object.hasOwn(labels.roles,role)?workflowSpan('project.roles.'+role,labels.roles[role]):esc(role||'');}
  function activityTitleMarkup(item){const p=item?.presentation;if(p?.schemaVersion==='WorkflowWorkPresentation.v1'&&workflowWorkTemplates.has(p.template))return workflowSpan('workflow.activity.'+p.template,item.title||'',p.params);return esc(item?.title||'');}
  function activityStageMarkup(stage){return stage==='VERIFICATION_PLAN_CHECKS'?progressSpan('programChecks'):workflowEnumSpan(stage);}
  function activityStatusMarkup(run,task,items=[]){const control=run?.control?.state;if(!run)return task?.recordStatus==='TOMBSTONED'?progressSpan('current.trash'):task?.recordStatus==='DELETING'?workflowSpan('workflow.view.deleting','Удаляется'):progressSpan('current.ready');if(control==='RUNNING'&&!run?.activity?.activeCount&&items[0]?.state==='QUEUED')return workflowEnumSpan('QUEUED');if(['COMPLETED','STOPPED','RESUMING','STOPPING','PAUSE_PENDING','PAUSED','RUNNING','WAITING','NEEDS_ATTENTION'].includes(control))return workflowSpan('workflow.view.control.'+control,run.control.label||label(run.status));return workflowEnumSpan(run.status);}
  function activityCurrentMarkup(run,task,items,last){
    if(items[0])return activityTitleMarkup(items[0]);if(run?.status==='COMPLETED')return progressSpan('current.done');if(run?.pendingQuestion)return progressSpan('current.question');if(run?.activeIncident?.status==='OPEN')return progressSpan('current.incident');
    if(['PAUSED','STOPPED'].includes(run?.control?.state))return last?.title&&!['DONE','CANCELLED'].includes(last.state)?progressSpan('current.stopped',{title:last.title}):progressSpan('current.before');
    return progressSpan(run?'current.next':task?.recordStatus==='TOMBSTONED'?'current.trash':'current.ready');
  }
  function activityMarkup(){
    if(state.workflowReadError)return `<details class="project-activity-group" data-project-activity${activityOpen?' open':''}><summary><strong>${progressSpan('heading')}</strong><em>${workflowSpan('workflow.view.unavailable','Состояние недоступно')}</em></summary><div class="project-activity-content"><div class="project-activity-error-body">${esc(state.workflowReadError)}</div><small>${progressSpan('unconfirmed')}</small></div></details>`;
    const task=state.detail?.task,run=state.detail?.run,items=run?.activity?.items||[],last=run?.activity?.last,controlState=run?.control?.state,status=activityStatusMarkup(run,task,items),current=activityCurrentMarkup(run,task,items,last);
    const hasSpec=run?.route==='PROJECT'&&run.settings?.usePlan&&run.settings.specificationWorkflowVersion===1,currentSpec=hasSpec&&run.stage==='EXECUTION'&&run.specificationSet?.phase!=='READY';
    const headline=!run?progressSpan('discussionReady'):items[0]?.presentation?.template==='whole'?current:(currentSpec?progressSpan('specPreparation'):activityStageMarkup(run.stage))+' · '+current;
    const observed=run?.progress?.stages||[],future=run?activityFuture(run):[],badge=controlState==='PAUSED'?'pause':controlState==='STOPPED'?'stop':run?.status==='WAITING'?'wait':'now';
    const trail=observed.flatMap((entry,index)=>{const last=index===observed.length-1,finished=run?.status==='COMPLETED';if(entry.stage==='EXECUTION'&&hasSpec)return [{name:progressSpan('specPreparation'),state:last&&currentSpec?'current':'done',badge:last&&currentSpec?badge:'before'},{name:activityStageMarkup('EXECUTION'),state:last&&currentSpec?'future':last&&!finished?'current':'done',badge:last&&currentSpec?'next':last&&!finished?badge:finished&&last?'done':'before'}];return [{name:activityStageMarkup(entry.stage),state:last&&!finished?'current':'done',badge:last?(finished?'done':badge):'before'}];}).concat(future.map(stage=>({name:activityStageMarkup(stage),state:'future',badge:'next'}))).map(entry=>`<li class="${entry.state}"><span>${entry.name}</span><b>${progressSpan('badge.'+entry.badge)}</b></li>`).join('');
    const waits=new Set(['CAPACITY','TRANSPORT','BASELINE','DEPENDENCY','USER','BLOCKED','RECOVERY']);
    const itemRows=items.length?items.map(item=>{const itemStatus=item.waitReason==='INTERRUPTED'?controlState==='PAUSED'?workflowEnumSpan('PAUSED'):controlState==='STOPPED'?workflowEnumSpan('STOPPED'):progressSpan('interrupted'):item.waitReason?waits.has(item.waitReason)?progressSpan('wait.'+item.waitReason):workflowEnumSpan(item.waitReason):workflowEnumSpan(item.state);return `<div class="project-activity-item"><strong>${item.title?activityTitleMarkup(item):item.role?roleSpan(item.role):progressSpan('work')}</strong><span>${roleSpan(item.role)} · ${itemStatus} · ${item.attemptNo?progressSpan('workAttempt',{count:item.attemptNo}):progressSpan('notStarted')}${item.sweep?' · '+progressSpan('checkSweep',{count:item.sweep}):''}</span></div>`;}).join(''):`<div class="project-activity-item"><strong>${current}</strong><span>${status}</span></div>`;
    const spec=run?.specificationSet?`<div class="project-activity-fact"><span>SPEC</span><b>${workflowEnumSpan(run.specificationSet.phase)} · ${progressSpan('accepted',{count:run.specificationSet.accepted,total:run.specificationSet.total})}</b></div>${run.specificationSet.units.map(unit=>`<div class="project-activity-fact project-activity-subfact"><span>${esc(unit.unitId)}</span><b>${progressSpan('unit.'+(unit.status==='accepted'?'accepted':unit.status==='checking'?'checking':'preparing'))}</b></div>`).join('')}`:'';
    const checks=Object.entries(run?.finalChecks||{}).map(([name,value])=>`<div class="project-activity-fact"><span>${workflowEnumSpan(name)}</span><b>${workflowEnumSpan(value.status)} · ${progressSpan('sweep',{count:value.sweep})}</b></div>`).join('');
    const progress=run?.progress,counts=progress?`<div class="project-activity-counts"><span>${progressSpan('executionCount',{count:progress.completedExecutionJobs})}</span><span>${progressSpan('checkCount',{count:progress.completedChecks})}</span><span>${progressSpan('issueCount',{count:progress.openIssues})}</span></div>${progress.checks?.length?`<div class="project-activity-facts">${progress.checks.map(row=>`<div class="project-activity-fact"><span>${roleSpan(row.role)}</span><b>${progressSpan('completedCount',{count:row.completed})}${row.withRemarks?' · '+progressSpan('revisedCount',{count:row.withRemarks}):''}</b></div>`).join('')}</div>`:''}`:'';
    return `<details class="project-activity-group" data-project-activity${activityOpen?' open':''}><summary><strong>${progressSpan('heading')}</strong><span>${headline}</span><em>${status}</em></summary><div class="project-activity-content"><div class="project-activity-task" title="${esc(task?.title||'')}">${task?.title?esc(task.title):progressSpan('choose')}</div>${itemRows}${run?`<div class="project-activity-facts">${spec}${checks}</div>${counts}${trail?`<div class="project-activity-section"><strong>${progressSpan('sequence')}</strong><ol class="project-stage-trail">${trail}</ol></div>`:''}${run.settings?'<small>'+progressSpan('routeHint')+'</small>':''}`:'<small>'+progressSpan('notLaunched')+'</small>'}</div></details>`;
  }
  function renderActivityOnly(){const group=right.querySelector('[data-project-activity]');if(group)group.outerHTML=activityMarkup();localizeWorkflowView();}
  const journalFileChanges=Object.freeze({added:"Добавлен",modified:"Изменён",deleted:"Удалён"});
  function journalChangeCaption(change){
    return Object.hasOwn(journalFileChanges,change)
      ?workflowSpan('workflow.journal.change.'+change,journalFileChanges[change])
      :esc(change);
  }
  function journalEntriesMarkup(){
    const view=journalView(),types=new Set(['message','file','check','error','control','note']);if(view.error)return `<p class="project-mode-error">${esc(view.error)}</p>`;if(!view.items.length)return '<p class="project-mode-empty">'+progressSpan(view.loading?'history.loading':'history.empty')+'</p>';
    return (view.truncated?'<button type="button" data-journal-newer>'+progressSpan('history.newer')+'</button>':'')+view.items.map(item=>`<article class="project-journal-entry" data-journal-entry="${esc(item.id)}" data-tone="${esc(item.type)}"><div class="project-journal-entry-head"><span>${progressSpan('history.entry.'+(types.has(item.type)?item.type:'event'))}${item.role?' · '+roleSpan(item.role):''}</span><time datetime="${esc(item.at)}" data-journal-time>${esc(item.at?.replace('T',' ').slice(0,19)||'')}</time></div><p class="project-journal-message-body">${journalMessageMarkup(item)}</p>${item.files?.length?`<details><summary>${progressSpan('history.fileCount',{count:item.files.length})}</summary>${item.files.map(file=>`<div class="project-journal-file"><span title="${esc(file.path)}">${journalChangeCaption(file.change)} · ${esc(file.path)}</span><div><button type="button" data-journal-file="current" data-journal-path="${esc(file.path)}">${progressSpan('history.current')}</button>${file.versionId?`<button type="button" data-journal-file="version" data-journal-path="${esc(file.path)}" data-journal-version="${esc(file.versionId)}">${progressSpan('history.version')}</button>`:''}</div></div>`).join('')}</details>`:''}</article>`).join('')+(view.cursor?'<button type="button" data-journal-more>'+progressSpan('history.earlier')+'</button>':'');
  }
  function localizeJournalCaption(){const tab=right.querySelector('[data-project-right-tab="history"]');if(tab)workflowBind(tab,journalView().unread?'workflow.progress.history.caption':'nav.history',{args:journalView().unread?{count:journalView().unread}:{}});}
  function renderJournalEntries(){const host=right.querySelector('[data-journal-entries]');if(host)host.innerHTML=journalEntriesMarkup();localizeWorkflowView();}
  async function loadJournalPage({more=false}={}){
    if(state.kind!=="project-workflow"||rightTab!=="history"||!state.projectSession||!state.selectedTaskId)return;
    const view=journalView();if(view.loading)return;
    if(more&&!view.cursor)return;
    const key=journalKey(),session=state.projectSession.projectCenterSessionId,taskId=state.selectedTaskId,filter=view.filter,density=view.density,request=++journalRequest,unreadAtStart=view.unread;
    view.request=request;view.loading=true;view.error="";renderJournalEntries();
    let completed=false;
    try{const page=await projectApi.journalPage(session,taskId,{filter,density,cursor:more?view.cursor:null,limit:30});if(request!==journalRequest||journalKey()!==key||journalView().filter!==filter||journalView().density!==density)return;
      const items=more?[...view.items,...(page.items||[])]:page.items||[];view.truncated=more&&(view.truncated||items.length>300);view.items=items.slice(0,300).length===items.length?items:items.slice(-300);view.cursor=page.cursor||null;view.loaded=true;if(!more)view.unread=Math.max(0,view.unread-unreadAtStart);completed=true;renderJournalEntries();
    }catch(error){if(request!==journalRequest||journalKey()!==key)return;view.error=error?.message||"История временно недоступна.";renderJournalEntries();}
    finally{
      // Release this journal's read even after another task became visible.
      // An older read must not clear the flag of its replacement.
      if(view.request===request)view.loading=false;
      if(request===journalRequest&&journalKey()===key&&state.kind==="project-workflow"){
        renderJournalEntries();if(completed&&view.unread&&rightTab==="history"){clearTimeout(journalRefreshTimer);journalRefreshTimer=setTimeout(()=>void loadJournalPage(),350);}
      }
    }
  }
  function compactActivityMarkup(){
    const run=state.detail?.run,item=run?.activity?.items?.[0],status=run?.control?.label||label(run?.status||"Готова к запуску");
    const part=[run?.status==="COMPLETED"?null:run?.stage?activityStageName(run.stage):"Обсуждение",item?.title,item?.attemptNo?`попытка №${item.attemptNo}`:null,run?.progress?.completedExecutionJobs?`работ ${run.progress.completedExecutionJobs}`:null,run?.progress?.completedChecks?`проверок ${run.progress.completedChecks}`:null].filter(Boolean).join(" · ");
    return `<div class="project-activity-compact"><strong>${esc(status)}</strong><span title="${esc(part)}">${esc(part)}</span></div>`;
  }
  function renderCompactActivityOnly(){const compact=right.querySelector(".project-activity-compact");if(compact)compact.outerHTML=compactActivityMarkup();localizeWorkflowView();}
  function renderCapsulesOnly(){
    const group=left.querySelector("[data-project-task-group]");if(!group)return;
    rememberCapsuleView();const template=document.createElement("template");template.innerHTML=capsuleMarkup();window.SidebarPanels.set(group,template.content.firstElementChild.innerHTML);
    updateWorkflowTaskCounts();localizeWorkflowView();
    const list=left.querySelector("[data-project-capsule-list]");if(list)list.scrollTop=capsuleScroll;
  }

  const futureSettings={sessionId:null,owner:null,value:null,draft:null,edits:[],pending:null,error:null};
  let futureSettingsSave=Promise.resolve();
  function ensureFutureSettings(){
    const sessionId=state.projectSession?.projectCenterSessionId;if(!sessionId)return;
    if(futureSettings.sessionId!==sessionId||futureSettings.owner!==viewOwner){Object.assign(futureSettings,{sessionId,owner:viewOwner,value:null,draft:null,edits:[],pending:null,error:null});futureSettingsSave=Promise.resolve();}
    if(futureSettings.value||futureSettings.pending||futureSettings.error)return;
    const owner=viewOwner,request=projectApi.settings(sessionId,null);futureSettings.pending=request;
    void request.then(value=>{if(viewOwner!==owner||futureSettings.sessionId!==sessionId||futureSettings.pending!==request)return;futureSettings.value=value;rebuildFutureDraft();futureSettings.error=null;},error=>{if(futureSettings.sessionId===sessionId&&futureSettings.pending===request)futureSettings.error=String(error?.message||error);}).finally(()=>{if(viewOwner===owner&&futureSettings.sessionId===sessionId&&futureSettings.pending===request){futureSettings.pending=null;if(state.kind==='project-workflow')renderWorkflow();}});
  }
  function queueFutureSettings(patch){
    const sessionId=state.projectSession?.projectCenterSessionId,owner=viewOwner;
    if(futureSettings.sessionId!==sessionId||!futureSettings.value)return Promise.reject(Error('Настройки проекта ещё не прочитаны.'));
    const changes=typeof patch==='function'?patch(futureSettings.draft||futureSettings.value):patch,intent={changes};
    futureSettings.edits.push(intent);rebuildFutureDraft();renderWorkflow();
    const request=futureSettingsSave.catch(()=>{}).then(async()=>{
      if(futureSettings.sessionId!==sessionId||viewOwner!==owner)return;
      try{
        const saved=await projectApi.patchSettings(sessionId,{changes,expectedSettingsRevision:futureSettings.value.projectSettingsRevision});
        if(futureSettings.sessionId!==sessionId||viewOwner!==owner)return;futureSettings.value=saved;
      }catch(error){
        if(futureSettings.sessionId===sessionId&&viewOwner===owner){try{const value=await projectApi.settings(sessionId,null);if(futureSettings.sessionId===sessionId&&viewOwner===owner)futureSettings.value=value;}catch(_){} }
        throw error;
      }finally{
        if(futureSettings.sessionId===sessionId&&viewOwner===owner){futureSettings.edits=futureSettings.edits.filter(item=>item!==intent);rebuildFutureDraft();if(state.kind==='project-workflow'){renderWorkflow();restoreRejectedQuickValues('future',futureSettings.draft,changes);}}
      }
    });futureSettingsSave=request;return request;
  }
  function rebuildFutureDraft(){futureSettings.draft=futureSettings.edits.reduce((value,intent)=>({...value,...intent.changes}),futureSettings.value);}
  function restoreRejectedQuickValues(scope,settings,changes){
    if(!settings)return;
    for(const field of left.querySelectorAll('[data-workflow-settings-scope="'+scope+'"] [data-project-quick-setting]')){
      const key=field.dataset.projectQuickSetting;if(!(key in changes))continue;
      const attempted=changes[key],current=field.type==='checkbox'?field.checked:field.type==='number'?Number(field.value):field.value;
      if(current!==attempted)continue;
      if(field.type==='checkbox')field.checked=key==='checkAfterEachStep'||key==='specConsistencyEnabled'?settings.planningMode!=='none'&&settings.executionMode==='steps'&&Boolean(settings[key]):Boolean(settings[key]);else field.value=settings[key]??'';
    }
  }
  function workflowFieldCurrent(field){
    const scope=field.closest('[data-workflow-settings-scope]');if(!scope)return false;
    return scope.dataset.workflowSettingsSession===state.projectSession?.projectCenterSessionId&&(scope.dataset.workflowSettingsScope==='future'||scope.dataset.workflowSettingsTask===state.selectedTaskId);
  }

  function workflowQuickMarkup(settings,preparedHandoff,route=state.nextTransferRoute){
    const hasPlan=settings.planningMode!=="none",finalOn=Boolean(settings.finalVerificationEnabled),projectRoute=preparedHandoff||route!=="DIRECT",stepsOn=hasPlan&&projectRoute&&settings.executionMode==='steps';
    const selectField=(name,title,values,enabled=true,wide=false)=>`<label class="${wide?'wide':''}"><span data-i18n-key="workflow.fields.${name}.label">${title}</span><select data-project-quick-setting="${name}"${enabled?'':' disabled'}>${values.map(([value,text])=>`<option data-i18n-key="workflow.fields.${name}.option.${value}" value="${value}"${settings[name]===value?' selected':''}>${text}</option>`).join('')}</select></label>`;
    const toggleField=(name,title,checked,enabled=true)=>`<label class="sidebar-switch" title="${title}" data-i18n-title="workflow.toggle.${name}"><input type="checkbox" role="switch" data-project-quick-setting="${name}" aria-label="${title}" data-i18n-aria-label="workflow.toggle.${name}"${checked?' checked':''}${enabled?'':' disabled'}></label>`;
    const checkNames={SPEC:'Соответствие',UI_QUALITY:'Интерфейс',SAFETY:'Безопасность',PERFORMANCE:'Производительность',FUNCTIONAL:'Работоспособность'};
    return `<details class="project-quick-settings sidebar-section" data-project-quick-disclosure${quickSettingsOpen()?' open':''}><summary data-i18n-key="workflow.quickHow">Как выполнять</summary><div class="project-quick-content sidebar-section-body"><div class="sidebar-field-grid">${selectField('workflowProfile','Профиль',[['fast','Быстро'],['balanced','Баланс'],['deep','Глубоко'],['custom','Свой']],true,true)}${preparedHandoff?'<span class="wide" data-i18n-key="workflow.handedMaterials">Переданные документы Проработки идеи</span>':`<label class="wide"><span data-i18n-key="workflow.sourceLabel">Источник</span><select data-project-transfer-route><option data-i18n-key="workflow.sourceProject" value="PROJECT"${route==='PROJECT'?' selected':''}>Обсуждение / принятые документы</option><option data-i18n-key="workflow.sourceDirect" value="DIRECT"${route==='DIRECT'?' selected':''}>Прямое поручение</option></select></label>`}${selectField('projectAutonomyMode','Участие в работе',[['USER_LEADS','Пользователь'],['COLLABORATIVE','Решаем вместе'],['AI_LEADS','ИИ ведёт'],['AUTONOMOUS','Автономно']],true,true)}${selectField('planningMode','План внедрения',[['none','Без плана'],['reuseAccepted','Принятый'],['generate','Создать новый']],projectRoute)}${selectField('executionMode','Выполнение',[['whole','Целиком'],['steps','По шагам']],hasPlan&&projectRoute)}${selectField('planDetail','Детализация нового плана',[['standard','Обычная'],['highGuidance','Подробная']],settings.planningMode==='generate'&&projectRoute,true)}</div><div class="sidebar-toggle-row"><span data-i18n-key="workflow.toggle.specConsistencyEnabled">Сверка пересечений спецификаций</span>${toggleField('specConsistencyEnabled','Сверка пересечений спецификаций',stepsOn&&Boolean(settings.specConsistencyEnabled),stepsOn)}</div><div class="sidebar-toggle-row"><span data-i18n-key="workflow.toggle.checkAfterEachStep">Проверки после шагов</span>${toggleField('checkAfterEachStep','Проверки после шагов',stepsOn&&settings.checkAfterEachStep!==false,stepsOn)}</div></div></details><section class="sidebar-section"><header><strong data-i18n-key="workflow.toggle.finalVerificationEnabled">Финальные проверки</strong>${toggleField('finalVerificationEnabled','Финальные проверки',finalOn)}</header><fieldset class="sidebar-section-body project-final-fields"${finalOn?'':' disabled'}><div class="sidebar-field-grid">${selectField('finalCheckScope','Охват проверок',[['whole','Целиком'],['items','По пунктам']],finalOn&&hasPlan&&projectRoute,true)}<label class="wide sidebar-sweep-field"><span data-i18n-key="workflow.maxPasses">Максимум проходов проверок</span><input type="number" min="1" max="10" data-project-quick-setting="maxCheckSweeps" value="${esc(settings.maxCheckSweeps)}"></label></div><div class="sidebar-direction-title" data-i18n-key="workflow.whatCheck">Что проверить</div><div class="sidebar-check-directions">${['SPEC','UI_QUALITY','SAFETY','PERFORMANCE','FUNCTIONAL'].map(check=>`<label><input type="checkbox" data-project-quick-check="${check}"${(settings.enabledFinalChecks||[]).includes(check)?' checked':''}${check==='FUNCTIONAL'?' disabled':''}><span data-i18n-key="workflow.check.${check}">${esc(checkNames[check])}</span></label>`).join('')}</div><div class="sidebar-final-group">${selectField('verificationParticipation','Проверка пользователем',[['ai','Не выделять отдельно'],['userAndAi','Отдельные задания']],true,true)}</div><div class="sidebar-final-group">${selectField('finalCheckBehavior','Поведение проверок',[['independent_audit',label('independent_audit')],['check_and_fix',label('check_and_fix')]],true,true)}</div><div class="sidebar-final-group sidebar-screenshot-field">${selectField('screenshotMode','Скриншоты',[['off','Выключены'],['relevant','По необходимости'],['required','Обязательны']])}<button type="button" data-project-instruction-settings="screenshots" title="Инструкции к снимкам" aria-label="Инструкции к снимкам" data-i18n-title="workflow.quickScreenshotInstructions" data-i18n-aria-label="workflow.quickScreenshotInstructions"><img src="assets/ui-sidebar-icons/materials.png" alt=""></button></div></fieldset></section><div class="sidebar-tool-actions"><button type="button" data-project-model-settings><img src="assets/ui-sidebar-icons/profile.png" alt=""><span data-i18n-key="workflow.quickModels">Модели и доступ</span></button><button type="button" data-project-instruction-settings="instructions"><img src="assets/ui-sidebar-icons/materials.png" alt=""><span data-i18n-key="workflow.quickInstructions">Инструкции</span></button></div>`;
  }
  function renderWorkflow(){
    if(state.settingsConfirmed&&!settingsDialog.open)state.settingsDraft=selectedQuickEdits.filter(edit=>edit.owner===viewOwner&&edit.sessionId===state.projectSession?.projectCenterSessionId&&edit.taskId===state.selectedTaskId).reduce((value,edit)=>({...value,...edit.changes}),state.settingsConfirmed);
    creatingWorkflowTask=workflowTaskCreations.has(state.projectSession?.projectCenterSessionId);
    chat.classList.remove("check-observed-chat");
    const priorHistory=right.querySelector("[data-journal-scroll]");if(priorHistory){const priorView=journalViews.get(priorHistory.dataset.journalOwner);if(priorView)priorView.scroll=priorHistory.scrollTop;}
    if(state.projectSession?.projectId&&zoomProjectId!==state.projectSession.projectId){zoomProjectId=state.projectSession.projectId;try{workflowZoom=Math.max(.55,Math.min(2,Number(localStorage.getItem(`vsc-project-workflow-zoom:${zoomProjectId}`))||1));}catch(_){workflowZoom=1;}}
    rememberDocumentDraft();rememberAcceptanceDraft();if(capsuleProjectId===state.projectSession?.projectId)rememberCapsuleView();
    if(capsuleProjectId!==state.projectSession?.projectId){const viewingTrash=state.detail?.task?.recordStatus==="DELETING"||state.detail?.task?.recordStatus==="TOMBSTONED";capsuleProjectId=state.projectSession?.projectId;try{capsulesOpen=localStorage.getItem(`vsc-project-task-group:${capsuleProjectId}`)!=="false";}catch(_){capsulesOpen=true;}try{activityOpen=localStorage.getItem(`vsc-project-activity-open:${capsuleProjectId}`)==="true";}catch(_){activityOpen=false;}if(!viewingTrash){trashOpen=false;trashTasks=[];}}
    for(const body of canvas.querySelectorAll(".project-document-body"))documentScrollPositions.set([state.projectSession?.projectId,body.closest("[data-project-sheet]")?.dataset.projectSheet].join(":"),body.scrollTop);
    const previousComposer=rememberComposer(),nextComposerKey=currentComposerKey(),focused=document.activeElement,focusedScroll=focused?.scrollTop||0,selection=focused?.selectionStart!=null?[focused.selectionStart,focused.selectionEnd]:null,leftScroll=left.scrollTop,rightScroll=right.querySelector(".project-mode-right-scroll")?.scrollTop||0;
    const disclosureState=new Map([...left.querySelectorAll("details"),...right.querySelectorAll("details")].filter(item=>!item.matches("[data-project-task-group],[data-project-capsule-details],[data-project-activity]")).map(item=>[item.querySelector("summary")?.textContent,item.open]));
    const query=state.query.trim().toLocaleLowerCase(),docs=state.documents.filter(doc=>(state.documentArea==="all"||documentArea(doc)===state.documentArea)&&(!query||`${documentInfo(doc).join(" ")} ${doc.title} ${doc.relativePath} ${doc.content}`.toLocaleLowerCase().includes(query)));
    const settings=state.settingsDraft||{},hasPlan=settings.planningMode!=="none",finalOn=Boolean(settings.finalVerificationEnabled);
    const preparedHandoff=state.detail?.launchPreview?.kind==="idea-implementation-handoff",checkOrder=["SPEC","UI_QUALITY","SAFETY","PERFORMANCE","FUNCTIONAL"];
    const quick=workflowQuickMarkup(settings,preparedHandoff);
    const futureQuick=futureSettings.sessionId===state.projectSession?.projectCenterSessionId&&futureSettings.value?workflowQuickMarkup(futureSettings.draft||futureSettings.value,false,workflowNewDraft().route):'<p class="project-mode-empty" role="status">Загрузка настроек…</p>';
    ensureFutureSettings();
    const documentPanel=`<header class="project-mode-head"><input data-project-mode-search type="search" value="${esc(state.query)}" placeholder="Поиск по документам…"><select data-project-document-area aria-label="Техническая область">${[["all","Все области"],["attachment","Переданные"],["advisor","Ассистент"],["tech","Техзадание"],["plan","План"],["verification","Проверки"],["source","Исходные снимки"],["other","Прочее"]].map(([value,title])=>`<option value="${value}"${state.documentArea===value?" selected":""}>${title}</option>`).join("")}</select></header><div class="project-mode-list">${groupDocuments(docs).map(([owner,items])=>`<details class="project-document-group" open><summary>${workflowOwnerMarkup(items[0])}</summary>${items.filter(doc=>!technicalDocument(doc)).map(navigationDocument).join("")}${items.some(doc=>technicalDocument(doc))?`<details><summary>${workflowSpan("workflow.view.serviceMaterials","Служебные материалы")}</summary>${items.filter(doc=>technicalDocument(doc)).map(navigationDocument).join("")}</details>`:""}</details>`).join("")||'<div class="project-mode-empty">'+workflowSpan('workflow.view.noDocuments','Документы не найдены.')+'</div>'}</div>`;
    window.SidebarPanels.set(left,`<div class="sidebar-page" data-sidebar-page="new" data-workflow-settings-scope="future" data-workflow-settings-session="${esc(state.projectSession?.projectCenterSessionId||'')}"><input type="text" class="workflow-new-title" data-project-new-title aria-label="Название задачи" placeholder="Название задачи" value="${esc(workflowNewDraft().title)}">${futureSettings.error?`<p class="project-mode-error">${esc(futureSettings.error)}</p>`:futureQuick}<button type="button" class="primary" data-project-new-task${creatingWorkflowTask?" disabled":""}>${creatingWorkflowTask?"Создаём…":"Создать задачу"}</button></div><div class="sidebar-page" data-sidebar-page="tasks">${workflowTaskFiltersMarkup()}${capsuleMarkup()}<details class="sidebar-section" data-workflow-selected-settings data-workflow-settings-scope="selected" data-workflow-settings-task="${esc(state.selectedTaskId||'')}" data-workflow-settings-session="${esc(state.projectSession?.projectCenterSessionId||'')}"><summary>${workflowSpan("workflow.view."+(settings.settingsTaskId?"selectedSettings":"nextSettings"),settings.settingsTaskId?"Настройки выбранной задачи":"Настройки следующих запусков")}</summary><div class="sidebar-section-body">${quick}</div></details>${trashMarkup()}</div>`);
    window.SidebarPanels.tabs(left,[{key:"new",title:"Новая задача",localeKey:"nav.newTask",page:left.querySelector('[data-sidebar-page="new"]')},{key:"tasks",title:"Задачи",localeKey:"nav.tasks",page:left.querySelector('[data-sidebar-page="tasks"]')}],{selected:state.selectedTaskId?"tasks":"new"});
    const sidebarScope=[state.projectSession?.projectId,state.selectedTaskId].join(":");if(workflowSidebarScope!==sidebarScope){workflowSidebarScope=sidebarScope;window.SidebarPanels.select(left,workflowExplicitNewProject===state.projectSession?.projectId?"new":state.selectedTaskId?"tasks":"new");}
    const run=state.detail?.run,task=state.detail?.task;
    const mapEnabled=Boolean(state.detail?.project?.mapSettings?.enabled),mapReady=state.overview?.project?.map?.status==="COMPLETE";
    const documentInfoMarkup=(doc,index)=>'<span data-workflow-document-info="'+esc(doc.documentId)+'" data-workflow-document-info-index="'+index+'">'+esc(documentInfo(doc)[index])+'</span>';
    const documentCard=doc=>`<article class="project-document-sheet${doc.documentId===state.selectedDocumentId?" selected":""}${doc.available===false?" unavailable":""}" data-project-sheet="${esc(doc.documentId)}"><header><div><small>${workflowOwnerMarkup(doc)}${doc.readOnly||task?.recordStatus!=="ACTIVE"?" · "+workflowSpan("workflow.view.readOnly","только чтение"):""}${doc.derived?" · "+workflowSpan("workflow.view.systemCreated","создано системой"):""}</small><h2>${documentInfoMarkup(doc,0)}</h2></div>${!doc.readOnly&&task?.recordStatus==="ACTIVE"?`<button type="button" data-project-document-edit="${esc(doc.documentId)}">${workflowSpan("workflow.view."+(state.editingDocumentId===doc.documentId?"cancel":"edit"),state.editingDocumentId===doc.documentId?"Отмена":"Изменить")}</button>`:""}</header>${state.editingDocumentId===doc.documentId&&task?.recordStatus==="ACTIVE"?`<textarea class="project-document-editor" data-project-document-editor>${esc(documentDrafts.get(documentDraftKey(state.projectSession?.projectId,state.selectedTaskId,doc.documentId))?.content??doc.content??"")}</textarea><button type="button" class="primary" data-project-document-save="${esc(doc.documentId)}">${workflowSpan("workflow.view.saveDocument","Сохранить документ")}</button>`:doc.available===false?'<div class="project-document-unavailable"><strong>'+workflowSpan("workflow.view.docEmpty","Документ ещё не заполнен")+'</strong><span>'+workflowSpan("workflow.view.docEmptyHint","Появится после обсуждения или подготовки этого этапа.")+'</span></div>':`<div class="project-document-body">${markdown(documentBody(doc))}</div>`}</article>`;
    const lanes=[["attachment","Переданные документы"],["advisor","Документы Ассистента"],["thinker","Документы Мыслителя"]].map(([owner,title])=>{const items=docs.filter(doc=>documentOwner(doc)===owner&&(!technicalDocument(doc)||doc.documentId===state.selectedDocumentId));return `<section class="project-document-lane" data-project-owner="${owner}"><header><strong>${workflowSpan("workflow.view.lane."+owner,title)}</strong><small>${workflowSpan("workflow.view.documentCount",items.length+" документов",{count:items.length})}</small></header><div>${items.map(documentCard).join("")||'<div class="project-mode-empty">'+workflowSpan('workflow.view.emptyLane','В этой секции нет документов по текущему фильтру.')+'</div>'}</div></section>`;}).join("");
    const launchPreview=state.detail?.launchPreview,transfer=workflowTransferPresentation(launchPreview,task),
      transferDisabled=state.busy||Boolean(launchPreview&&!launchPreview.canStart)||Boolean(task?.preparation&&!run&&!state.documents.some(doc=>doc.relativePath==="CURRENT_TASK.json"&&doc.available));
    const navDocs=docs.filter(doc=>!technicalDocument(doc)||doc.documentId===state.selectedDocumentId),navSelected=docs.find(doc=>doc.documentId===state.selectedDocumentId)||navDocs[0];
    const control=run?.control;
    const workflowControls=task?.recordStatus!=="ACTIVE"||!run?"":`${control?.canResume?'<button type="button" data-project-workflow-action="RESUME_RUN" class="primary">Продолжить</button>':control?.canPause?'<button type="button" data-project-workflow-action="PAUSE_RUN">Пауза</button>':`<span role="status">${esc(control?.label||label(run.status))}</span>`}${control?.canStop?'<button type="button" data-project-workflow-action="STOP_RUN">Стоп</button>':""}`;
    window.SidebarPanels.unchangedView(canvas,`<header class="project-mode-toolbar project-workflow-breadcrumbs" aria-label="Навигация по документам"><nav><select data-project-nav-owner aria-label="Документы роли">${[["attachment","Переданные"],["advisor","Ассистент"],["thinker","Мыслитель"]].map(([owner,title])=>`<option value="${owner}"${documentOwner(navSelected||{})===owner?" selected":""}>${title}</option>`).join("")}</select><span aria-hidden="true">›</span><select data-project-nav-document aria-label="Перейти к документу">${navDocs.filter(doc=>documentOwner(doc)===documentOwner(navSelected||{})).map(doc=>`<option value="${esc(doc.documentId)}"${doc.documentId===state.selectedDocumentId?" selected":""}>${esc(documentInfo(doc)[0])}</option>`).join("")}</select></nav><small class="project-phase-chip" title="Текущий этап работы">${esc(label(run?.stage||"DISCUSSION"))}</small><div>${workflowControls}${run?.mapEligible&&mapEnabled?'<button type="button" data-project-workflow-action="MAP_REFRESH">Обновить карту</button>':""}${mapReady?'<button type="button" data-project-open-map>Открыть карту</button>':""}</div></header><div class="project-document-plane">${docs.length?lanes:'<div class="project-mode-empty">'+workflowSpan('workflow.view.noTaskDocuments','У выбранной проектной задачи пока нет доступных документов.')+'</div>'}</div>`,{owner:viewOwner,key:[state.projectSession?.projectCenterSessionId,state.selectedTaskId].join(":"),anchor:".project-document-plane"});
    if(!state.settingsConfirmed||settings.settingsLocked||settings.settingsTaskId&&settings.settingsTaskId!==task?.taskId)for(const field of left.querySelectorAll('[data-workflow-settings-scope="selected"] input,[data-workflow-settings-scope="selected"] select,[data-workflow-settings-scope="selected"] textarea,[data-workflow-settings-scope="selected"] [data-project-quick-profile]'))field.disabled=true;
    applyWorkflowZoom();
    syncWorkflowControls();
    const tasks=state.overview?.tasks||[],selected=state.documents.find(doc=>doc.documentId===state.selectedDocumentId);
    const q=task?.recordStatus==="ACTIVE"?run?.pendingQuestion:null,acceptance=task?.recordStatus==="ACTIVE"?run?.userAcceptance?.active:null;
    const question=q?`<article class="project-mode-card project-question-card"><h3>${progressSpan("question.waiting")}</h3><p>${progressSpan("question.location")}</p><button type="button" data-project-open-thinker class="primary">${progressSpan("question.open")}</button></article>`:"";
    const acceptanceDraft=acceptance?acceptanceDrafts.get(acceptanceDraftKey(state.projectSession?.projectId,state.selectedTaskId,acceptance.acceptanceId))||"":"";
    const acceptanceCard=acceptance?`<article class="project-mode-card project-question-card"><h3>${progressSpan("acceptance.heading",{count:run.userAcceptance.completed+1,total:run.userAcceptance.total})}</h3><small>${progressSpan("acceptance.action")}</small><p>${esc(acceptance.action)}</p><small>${progressSpan("acceptance.expected")}</small><p>${esc(acceptance.expected)}</p><div class="project-card-actions"><button type="button" class="primary" data-user-acceptance-action="passed">${progressSpan("acceptance.passed")}</button><button type="button" data-user-acceptance-action="skipped">${progressSpan("acceptance.skip")}</button></div><form data-user-acceptance-comment data-project-id="${esc(state.projectSession?.projectId)}" data-task-id="${esc(state.selectedTaskId)}" data-acceptance-id="${esc(acceptance.acceptanceId)}"><textarea name="comment" placeholder="Если нужно исправление — напишите замечание">${esc(acceptanceDraft)}</textarea><button type="submit">${progressSpan("acceptance.send")}</button></form></article>`:"";
    const issues=(run?.issues||[]).filter(item=>item.status!=="RESOLVED");
    const routeCard=(config,title)=>{const planned=config.planningMode?config.planningMode!=="none":Boolean(config.usePlan),finalEnabled=config.finalVerificationEnabled??Boolean(config.enabledChecks?.length),names=config.enabledFinalChecks||config.enabledChecks||[];return `<details class="project-mode-card"><summary>${workflowSpan("workflow.view."+(run?"currentRun":"nextRun"),title)}</summary><div class="project-mode-facts"><span>${workflowSpan("workflow.view.process.implementation","Внедрение")}</span><b>${workflowSpan("workflow.view.process."+(planned?(config.executionMode==="steps"?((config.checkAfterEachStep??config.stepCheckEnabled??config.localStepCheck??true)?"stepsChecked":"steps"):"whole"):"noPlan"),planned?(config.executionMode==="steps"?((config.checkAfterEachStep??config.stepCheckEnabled??config.localStepCheck??true)?"По шагам с проверкой каждого":"По шагам"):"По плану целиком"):"Техзадание без плана")}</b><span>${workflowSpan("workflow.view.process.final","Финальные проверки")}</span><b>${finalEnabled?(names.length?names.map(workflowEnumSpan).join(" → "):workflowEnumSpan("FUNCTIONAL")):workflowSpan("workflow.view.process.off","Выключены")}</b><span>${workflowSpan("workflow.view.process.decisions","Решения")}</span><b>${workflowEnumSpan(config.projectAutonomyMode||settings.projectAutonomyMode)}</b></div></details>`;};
    const processInfo=routeCard(run?.settings||settings,run?"Порядок текущего запуска":"При следующей передаче");
    const progress=run?.progress;
    const issueProjection=issues.length?`<article class="project-mode-card"><h3>${progressSpan("issues.heading",{count:issues.length})}</h3>${issues.map(issue=>`<div class="project-runtime-entry"><strong>${esc(issue.problem)}</strong><span>${esc(issue.expected)}</span><small>${esc(issue.scope||issue.criterionRef||"")}</small></div>`).join("")}</article>`:"";
    const incident=run?.activeIncident?.status==="OPEN"?`<article class="project-mode-card project-mode-incident"><h3>${progressSpan("incident.heading")}</h3><p>${run.recoveryAvailable?progressSpan("incident.recovery"):esc(run.activeIncident.kind)}</p><small>${esc(run.activeIncident.evidenceRef||"")}</small></article>`:"";
    const result=run?.result?`<article class="project-mode-card"><h3>${progressSpan("result.heading")}</h3><div class="project-mode-facts"><span>${progressSpan("result.revision")}</span><b>${esc(run.result.candidateRevision)}</b><span>${progressSpan("result.completed")}</span><b>${esc(run.result.completedAt)}</b><span>${progressSpan("result.limitations")}</span><b>${run.result.knownLimitations?.length?esc(run.result.knownLimitations.join("; ")):progressSpan("result.none")}</b></div></article>`:"";
    const journal=journalView();
    window.SidebarPanels.set(right,`<header class="project-mode-head"><div class="project-right-tabs" role="tablist" aria-label="Правая панель внедрения"><button type="button" role="tab" data-project-right-tab="tasks" aria-selected="${rightTab==="tasks"}"><span data-i18n-key="nav.work">Работа</span></button><button type="button" role="tab" data-project-right-tab="documents" aria-selected="${rightTab==='documents'}"><span data-i18n-key="nav.documents">Документы</span></button><button type="button" role="tab" data-project-right-tab="chats" aria-selected="${rightTab==='chats'}"><span data-i18n-key="nav.chats">Чаты</span></button><button type="button" role="tab" data-project-right-tab="history" aria-selected="${rightTab==="history"}"><span data-i18n-key="nav.history">История</span>${journal.unread?` · ${journal.unread}`:""}</button><button type="button" data-project-settings class="sidebar-right-gear" title="Настройки внедрения" aria-label="Настройки внедрения">⚙</button></div></header><article class="project-mode-card workflow-draft-info"><h3 data-workflow-draft-title>Новая задача</h3><small>Подготовка · ещё не создана</small></article><div class="project-right-page" data-right-page="tasks"${rightTab==="tasks"?"":" hidden"}>${compactActivityMarkup()}<div class="project-mode-right-scroll">${question}${acceptanceCard}${processInfo}${incident}${issueProjection}${result}${selected?`<article class="project-mode-card"><h3>${documentInfoMarkup(selected,0)}</h3><p>${documentInfoMarkup(selected,1)}</p><details><summary>${workflowSpan("workflow.view.fileDetails","Сведения о файле")}</summary><div class="project-mode-facts"><span>${workflowSpan("workflow.view.owner","Владелец")}</span><b>${workflowOwnerMarkup(selected)}</b><span>${workflowSpan("workflow.view.path","Путь")}</span><b>${esc(selected.relativePath)}</b><span>${workflowSpan("workflow.view.revision","Ревизия")}</span><b>${selected.revision?esc(selected.revision):workflowSpan("workflow.view.notCreated","не создана")}</b><span>${workflowSpan("workflow.view.access","Доступ")}</span><b>${workflowSpan("workflow.view."+(selected.readOnly?"readOnly":"editable"),selected.readOnly?"только чтение":"редактирование")}</b></div></details></article>`:""}</div></div><div class="project-right-page" data-right-page="documents"${rightTab==='documents'?'':' hidden'}>${documentPanel}</div><div class="project-right-page workflow-workers-pane" data-right-page="chats"${rightTab==='chats'?'':' hidden'}>${workflowWorkers.markup()}</div><div class="project-right-page project-right-history" data-right-page="history"${rightTab==="history"?"":" hidden"}><div class="project-journal-toolbar"><strong title="${esc(task?.title||"")}">${esc(task?.title||"Выберите задачу")}</strong><select data-journal-filter aria-label="Фильтр истории">${[["all","Все"],["message","Сообщения"],["file","Файлы"],["check","Проверки"],["error","Ошибки"]].map(([value,title])=>`<option value="${value}"${journal.filter===value?" selected":""}>${title}</option>`).join("")}</select><select data-journal-density aria-label="Насыщенность истории" title="Главное: итоги и ошибки; Ход: плюс сообщения; Подробно: плюс файлы">${[["key","Главное"],["work","Ход"],["all","Подробно"]].map(([value,title])=>`<option value="${value}"${journal.density===value?" selected":""}>${title}</option>`).join("")}</select></div><div class="project-journal-scroll" data-journal-scroll data-journal-owner="${esc(journalKey())}">${activityMarkup()}<div class="project-journal-entries" data-journal-entries>${journalEntriesMarkup()}</div></div></div>`);
    const channelMessages=state.messages.filter(item=>item.channel===state.chatChannel),thinkerReady=Boolean(run),channelTitle=state.chatChannel==="thinker"?"Мыслитель":"Ассистент",channelHint=task?.recordStatus!=="ACTIVE"?"История доступна для просмотра. Восстановите задачу, чтобы продолжить.":state.chatChannel==="thinker"?(thinkerReady?"Техническое обсуждение активированной работы":"Станет доступен после явной передачи в работу"):"Обсуждение замысла и подготовка передачи",handoffDocuments=state.documents.filter(item=>item.scope==="attachment"),handoffLibrary=handoffDocuments.length?`<details class="project-chat-document-library"><summary>▧ Документы · ${handoffDocuments.length}</summary><div>${handoffDocuments.map(item=>`<button type="button" data-project-document="${esc(item.documentId)}"><strong>${esc(item.title)}</strong><small>${esc(item.relativePath)} · r${esc(item.revision)}</small></button>`).join("")}</div></details>`:"";
    const chatChanged=window.SidebarPanels.unchangedView(chat,`<div class="project-mode-chat-history codex-chat-history">${channelMessages.map(item=>`<article class="codex-message ${item.role==="user"?"user":"assistant"}">${workflowMessageBody(item)}${item.metadata?.attachments?.length?`<div class="project-message-materials">${item.metadata.attachments.map(file=>`<span title="${esc(file.sourcePath)}">▧ ${esc(file.name)}</span>`).join("")}</div>`:""}</article>`).join("")||`<div class="project-mode-empty">${esc(channelHint)}</div>`}${state.chatChannel==="thinker"?questionCard(q):""}</div><form class="project-mode-composer codex-composer" data-project-chat-form ${task?"":"hidden"}><div class="project-mode-chat-head"><div class="project-channel-switch" role="tablist" aria-label="Канал проработки проекта"><button type="button" role="tab" data-project-channel="advisor" aria-selected="${state.chatChannel==="advisor"}" class="${state.chatChannel==="advisor"?"active":""}">Ассистент</button><button type="button" role="tab" data-project-channel="thinker" aria-selected="${state.chatChannel==="thinker"}" class="${state.chatChannel==="thinker"?"active":""}">Мыслитель</button></div>${handoffLibrary}${task?`<div class="project-launch-capsule"><button type="button" data-project-workflow-action="transfer" class="primary project-chat-transfer"${transferDisabled?" disabled":""}>${esc(transfer.actionLabel)}</button>${transfer.previewLabel?`<span data-workflow-launch-caption title="${esc(transfer.diagnostic||transfer.previewLabel)}">${esc(transfer.previewLabel)}</span>`:""}</div>`:""}<div class="project-mode-chat-context"><strong>${channelTitle}</strong><small>${esc(task?.title||"Выберите задачу")} · ${esc(channelHint)}</small></div></div><div class="project-chat-materials" data-project-attachments></div><div class="codex-chat-input-row"><div class="codex-chat-input-shell"><textarea class="codex-chat-input" name="message" placeholder="${state.chatChannel==="thinker"?"Технический вопрос по активированной работе…":"Обсудите замысел и подготовьте передачу…"}" ${state.chatChannel==="thinker"&&!thinkerReady?"disabled":""}></textarea></div><div class="codex-chat-actions"><div class="project-chat-tools"><button type="button" data-project-attach title="Прикрепить файлы" aria-label="Прикрепить файлы">＋ Файл</button><button type="button" data-project-voice aria-label="Записать голос">🎙</button><button type="button" data-project-voice-cancel hidden>Отмена записи</button><button type="button" data-project-voice-retry hidden>Повторить распознавание</button></div><span data-project-voice-status hidden></span><button class="primary" type="submit" ${state.chatChannel==="thinker"&&!thinkerReady?"disabled":""}>Отправить ↑</button></div></div></form>`,{owner:viewOwner,key:JSON.stringify([nextComposerKey,creatingWorkflowTask,(state.overview?.tasks||[]).map(item=>[item.taskId,item.title,item.recordStatus])]),anchor:".project-mode-chat-history"});
    if(chatChanged){attachComposer(previousComposer,nextComposerKey);mountWorkflowComposer();}
    else syncComposerState();
    if(task&&task.recordStatus!=="ACTIVE")chat.querySelector("[data-project-chat-form]")?.setAttribute("hidden","");
    for(const item of [...left.querySelectorAll("details"),...right.querySelectorAll("details")]){const key=item.querySelector("summary")?.textContent;if(!item.matches("[data-project-quick-disclosure],[data-project-task-group],[data-project-capsule-details],[data-project-activity]")&&disclosureState.has(key))item.open=disclosureState.get(key);}
    left.scrollTop=leftScroll;const rightScroller=right.querySelector(".project-mode-right-scroll");if(rightScroller)rightScroller.scrollTop=rightScroll;
    const journalScroller=right.querySelector("[data-journal-scroll]");if(journalScroller)journalScroller.scrollTop=journal.scroll;
    if(rightTab==="history"&&!journal.loaded&&!journal.loading)void loadJournalPage();
    const capsuleList=left.querySelector("[data-project-capsule-list]");if(capsuleList)capsuleList.scrollTop=capsuleScroll;
    const restoreFocus=focused?.matches?.("[data-project-mode-search]")?left.querySelector("[data-project-mode-search]"):focused?.matches?.("[data-project-document-editor]")?canvas.querySelector("[data-project-document-editor]"):focused?.isConnected?focused:null;if(restoreFocus){restoreFocus.focus({preventScroll:true});if(selection&&restoreFocus.setSelectionRange)restoreFocus.setSelectionRange(...selection);if(focused!==restoreFocus&&focused?.matches?.("[data-project-document-editor]"))restoreFocus.scrollTop=focusedScroll;}
    window.SafeMarkdown?.fitTables?.(canvas,{layout:"document"});
    for(const body of canvas.querySelectorAll(".project-document-body"))body.scrollTop=documentScrollPositions.get([state.projectSession?.projectId,body.closest("[data-project-sheet]")?.dataset.projectSheet].join(":"))||0;
    const focusKey=[state.projectSession?.projectId,state.selectedDocumentId].join(":");if(lastFocusedDocument!==focusKey){scrollSelectedDocument();lastFocusedDocument=focusKey;}
    window.SidebarPanels.rightHeader(right,{tabs:".project-right-tabs",gear:"[data-project-settings]"});
    syncWorkflowDraftView();
    applyWorkflowLoadIndicators();localizeWorkflowView();
  }
  function workflowDocumentViewport(){
    const rect=canvas.getBoundingClientRect(),leftSidebar=app.classList.contains("left-collapsed")?null:leftHost.getBoundingClientRect(),rightSidebar=app.classList.contains("right-collapsed")?null:rightHost.getBoundingClientRect();
    const leftEdge=Math.max(rect.left,leftSidebar?.right||rect.left)+12,rightEdge=Math.min(rect.right,rightSidebar?.left??rect.right)-12;
    const navigation=typeof window!=="undefined"?window.CanvasUiKit?.get(canvas)?.shell:null,chromeHeight=navigation?Math.max(0,...[...navigation.children].map(n=>n.getBoundingClientRect().height)):(canvas.querySelector(".project-workflow-breadcrumbs")?.offsetHeight||0);
    return {left:leftEdge,right:Math.max(leftEdge+1,rightEdge),width:Math.max(1,rightEdge-leftEdge),top:rect.top+chromeHeight+24};
  }
  function scrollSelectedDocument(){
    const sheet=canvas.querySelector(`[data-project-sheet="${CSS.escape(state.selectedDocumentId||"")}"]`);if(!sheet)return;
    const view=workflowDocumentViewport(),rect=sheet.getBoundingClientRect(),left=view.left+Math.max(0,(view.width-rect.width)/2);
    canvas.scrollTo({left:Math.max(0,canvas.scrollLeft+rect.left-left),top:Math.max(0,canvas.scrollTop+rect.top-view.top),behavior:"auto"});
  }
  function fitSelectedWorkflowDocument(){
    if(state.kind!=="project-workflow")return false;const sheet=canvas.querySelector(`[data-project-sheet="${CSS.escape(state.selectedDocumentId||"")}"]`);if(!sheet)return setWorkflowZoom(1);
    const view=workflowDocumentViewport(),width=sheet.getBoundingClientRect().width/workflowZoom;
    setWorkflowZoom(Math.min(1,view.width/Math.max(1,width)));scrollSelectedDocument();return true;
  }
  const workflowControlPending = new Map();
  const currentWorkflowControlKey = () => state.projectSession&&state.detail?.run ? JSON.stringify([state.projectSession.projectId,state.detail.task.taskId,state.detail.run.runId]) : null;
  function syncWorkflowControls(){
    const pending=workflowControlPending.get(currentWorkflowControlKey());
    for(const type of ["PAUSE_RUN","STOP_RUN","RESUME_RUN"]){
      const button=canvas.querySelector(`[data-project-workflow-action="${type}"]`);
      if(!button)continue;
      button.disabled=Boolean(pending);
    }
  }
  async function workflowCommand(type,payload={}){
    const detail=state.detail,session=state.projectSession;if(!detail||!session)return null;
    if(type==="DELETE_TASK"&&!confirmWorkflowTrash(detail.task.title))return null;
    const selectedAt=detail.task.taskId,documentAt=state.selectedDocumentId;
    const controls=["PAUSE_RUN","STOP_RUN","RESUME_RUN"],controlled=controls.includes(type);
    const controlKey=controlled?currentWorkflowControlKey():null;
    if(controlled){if(!controlKey||workflowControlPending.has(controlKey))return null;workflowControlPending.set(controlKey,type);syncWorkflowControls();}
    try{
      const result=await projectApi.command(session.projectCenterSessionId,{commandId:crypto.randomUUID(),projectCenterSessionId:session.projectCenterSessionId,projectId:session.projectId,projectTaskId:detail.task.taskId,type,expectedTaskRevision:detail.task.transferRevision,expectedLifecycleRevision:detail.task.lifecycleRevision||0,expectedRunRevision:detail.run?.stateRevision??null,payload:{...(detail.run?{runId:detail.run.runId}:{}),...payload}});
      if(type==="DELETE_TASK"&&trashOpen){trashTasks=(await projectApi.trash(session.projectCenterSessionId)).tasks;renderTrashOnly();}
      if(state.kind==="project-workflow"&&state.projectSession?.projectCenterSessionId===session.projectCenterSessionId&&state.selectedTaskId===selectedAt&&(!navigationTarget||navigationTarget===selectedAt))await loadWorkflow({taskId:selectedAt,documentId:documentAt});
      else scheduleWorkflowRefresh({projectId:session.projectId,taskId:selectedAt});
      return result;
    }finally{if(controlled){workflowControlPending.delete(controlKey);if(currentWorkflowControlKey()===controlKey)syncWorkflowControls();}}
  }
  async function capsuleCommand(taskId,type,extraPayload={}){
    const session=state.projectSession,task=state.overview?.tasks?.find(item=>item.taskId===taskId);
    if(!session||!task)return;
    if(type==="DELETE_TASK"&&!confirmWorkflowTrash(task.title))return;
    const projectId=session.projectId,run=task.run,key=capsuleCommandKey(projectId,taskId,run?.runId),commandId=crypto.randomUUID();
    if(capsulePending.get(key)?.label)return;
    capsulePending.set(key,{type,label:type==="DELETE_TASK"?"Удаляется…":type==="STOP_RUN"?"Останавливается…":type==="PAUSE_RUN"?"Останавливается…":type==="RESUME_RUN"?"Продолжаем…":"Запускаем…"});renderCapsulesOnly();
    try{
      let payload={...(run?{runId:run.runId}:{}) ,...extraPayload};
      if(type==="TRANSFER_TO_WORK"&&!Object.keys(extraPayload).length){
        const detail=await projectApi.detail(session.projectCenterSessionId,taskId);
        if(detail.task.transferRevision!==task.transferRevision)throw new Error("Задача обновилась. Повторите запуск из свежей капсулы.");
        const preview=detail.launchPreview;
        if(preview?.kind==="idea-implementation-handoff"){
          if(!preview.canStart)throw new Error(preview.errorMessage||"Задача пока не готова к запуску.");
          payload={route:"PROJECT",preview:{taskGeneration:preview.taskGeneration,taskRevision:preview.taskRevision,attachmentSetRevision:preview.attachmentSetRevision,projectSettingsRevision:preview.projectSettingsRevision}};
        }else payload={route:"PROJECT"};
      }
      await projectApi.command(session.projectCenterSessionId,{commandId,projectCenterSessionId:session.projectCenterSessionId,projectId,projectTaskId:taskId,type,expectedTaskRevision:task.transferRevision,expectedLifecycleRevision:task.lifecycleRevision||0,expectedRunRevision:run?.stateRevision??null,payload});
      if(type==="DELETE_TASK"&&trashOpen){trashTasks=(await projectApi.trash(session.projectCenterSessionId)).tasks;renderTrashOnly();}
      capsulePending.delete(key);
      if(state.kind==="project-workflow"&&state.projectSession?.projectCenterSessionId===session.projectCenterSessionId){
        await refreshTaskOverview();
        if(state.selectedTaskId===taskId&&(!navigationTarget||navigationTarget===taskId))await loadWorkflow({taskId,documentId:state.selectedDocumentId});
      }
    }catch(error){
      const refusal=labels.workflowCommandFailure(error);
      const caption=refusal?{key:refusal.key,args:{}}:null;
      capsulePending.set(key,{error:refusal?.diagnostic||error?.message||"Команда не выполнена.",caption});
      if(state.projectSession?.projectCenterSessionId===session.projectCenterSessionId)renderCapsulesOnly();
    }
    finally{if(!capsulePending.get(key)?.error)capsulePending.delete(key);if(state.projectSession?.projectCenterSessionId===session.projectCenterSessionId)renderCapsulesOnly();}
  }

  async function restoreTrashTask(taskId){
    const session=state.projectSession,item=trashTasks.find(task=>task.taskId===taskId);
    if(!session||!item||item.recordStatus!=="TOMBSTONED")return;
    try{
      await projectApi.command(session.projectCenterSessionId,{commandId:crypto.randomUUID(),projectCenterSessionId:session.projectCenterSessionId,projectId:session.projectId,projectTaskId:taskId,type:"RESTORE_TASK",expectedTaskRevision:item.transferRevision,expectedLifecycleRevision:item.lifecycleRevision,expectedRunRevision:null,payload:{}});
      trashTasks=(await projectApi.trash(session.projectCenterSessionId)).tasks;
      renderTrashOnly();
      await refreshTaskOverview();
      if(state.selectedTaskId===taskId)await loadWorkflow({taskId});
    }catch(error){showUiError(error?.message,"taskRestore","Задача не восстановлена.");}
  }

  async function openProjectSettings(tab="models",guard=()=>true,forNew=false){
    const view=viewOwner,sessionAtRequest=state.projectSession;if(!sessionAtRequest||state.kind!=="project-workflow"||!guard())return;
    await quickSettingsSave.catch(()=>{});
    if(forNew)await futureSettingsSave;
    if(viewOwner!==view||state.projectSession!==sessionAtRequest||state.kind!=="project-workflow"||!guard())return;
    const taskAtRequest=state.selectedTaskId,owner=sessionAtRequest.projectCenterSessionId,[settings,prompts]=await Promise.all([projectApi.settings(owner,forNew?null:taskAtRequest),projectApi.prompts(owner,forNew?null:taskAtRequest),refreshModelCatalog()]);
    if(viewOwner!==view||state.projectSession?.projectCenterSessionId!==owner||state.selectedTaskId!==taskAtRequest||state.kind!=="project-workflow"||!guard())return;
    state.settingsConfirmed=settings;state.settingsBaseline=structuredClone(settings);state.settingsDraft=structuredClone(settings);state.settingsOwner=owner;state.promptSnapshot=prompts;
    state.selectedPromptId=Object.keys(state.promptSnapshot.entries||{})[0]||null;state.settingsPanelGroup=["instructions","prompts","screenshots"].includes(tab)?"instructions":"models";state.settingsTab=tab;state.pendingPromptBundle=null;state.promptBundlePreview=null;renderProjectSettings();settingsDialog.showModal();
  }
  const modelRoleHelp={
    advisor:["Обсуждение замысла","Обсуждает пожелания пользователя и ведёт документы Ассистента. Передаёт согласованные материалы Мыслителю."],
    thinker:["Техническая проработка","Уточняет архитектуру, готовит технические документы и план, если он включён в настройках."],
    specAuthor:["Подготовка шага к исполнению","Изучает актуальный код, TECH и очередной шаг плана, затем готовит краткую исполнимую спецификацию."],
    specAnalyzer:["Пересечения спецификаций","После подготовки всего набора находит противоречия и пересекающиеся изменения."],
    specEditor:["Согласование набора","Точечно исправляет спецификации по результатам анализа, не меняя продукт и исходный план."],
    executor:["Выполнение изменений","Изменяет код по переданному техническому заданию — целиком или по шагам согласно настройкам."],
    supervisor:["Сопровождение выполнения","Следит за выполнением задачи и обрабатывает ситуации, требующие вмешательства в ходе работы."],
    mapBuilder:["Обновление карты","Актуализирует карту проекта, когда обновление включено в настройках."],
    documentChecker:["Проверка документов","Проверяет подготовленные документы перед их дальнейшим использованием в процессе."],
    stepVerifier:["Проверка текущего шага","Проверяет выполненный шаг перед переходом к следующему. Это не финальная проверка всего проекта."],
    finalSpec:["Соответствие заданию","Сверяет итог внедрения с согласованными требованиями, если включены финальные проверки."],
    finalFunctional:["Работоспособность","Проверяет работоспособность результата последней в серии включённых финальных проверок."],
    finalUiQuality:["Качество интерфейса","Проверяет интерфейс по выбранной инструкции финальной проверки."],
    finalSafety:["Безопасность","Выполняет включённую финальную проверку безопасности по выбранной инструкции."],
    finalPerformance:["Производительность","Выполняет включённую финальную проверку производительности по выбранной инструкции."]
  };
  function settingsRoleHelp(id,title,description){return '<button type="button" class="settings-help-trigger" popovertarget="settings-help-'+esc(id)+'" aria-label="Описание: '+esc(title)+'">?</button><div id="settings-help-'+esc(id)+'" class="settings-help-popover" popover><strong>'+esc(title)+'</strong><p>'+esc(description)+'</p><p>Выбранная модель и глубина применяются только к этой роли. Инструкция роли определяет содержание её работы.</p></div>';}
  // Bind only chrome owned by this form. Values, prompt bodies and custom text
  // remain in their existing controls; locale changes never rebuild the form.
  function localizeWorkflowSettings(){
    const form=settingsDialog.querySelector('[data-workflow-settings-form]'),i18n=window.CanvasI18n;if(!form||!i18n?.getState().applied)return;
    const text=(selector,key)=>i18n.bind(form.querySelector(selector),key);
    const caption=(selector,key)=>{const label=form.querySelector(selector)?.closest('label'),node=label&&[...label.childNodes].find(node=>node.nodeType===3&&node.nodeValue.trim());if(node)i18n.bind(label,key,{textNode:node});};
    const settings=state.settingsDraft;
    text('h2','workflow.settings.heading.'+(state.settingsPanelGroup==='instructions'?'instructions':'models'));
    text('header small','workflow.settings.'+(settings.settingsLocked?'locked':settings.settingsScope==='task-preparation'?'taskScope':'futureScope'));
    i18n.bind(form.querySelector('header button[value="cancel"]'),'action.close',{attribute:'aria-label'});
    text('footer button[value="cancel"]','action.cancel');text('[data-project-settings-save]','workflow.settings.save');
    for(const button of form.querySelectorAll('[data-settings-tab]'))i18n.bind(button,'workflow.settings.tab.'+button.dataset.settingsTab);
    for(const [selector,key]of [['[data-setting="helperAgents"]','helperAgents'],['[data-setting="accessMode"]','writeScope'],['[data-canvas-rules-open]','projectRules'],['[data-setting="screenshotMode"]','screenshotMode'],['[data-setting="screenshotInstructions"]','screenshotPolicy'],['[data-map="enabled"]','mapUpdate'],['[data-map="runAfterComplete"]','mapAfter'],['[data-setting="preparationInstructions"]','preparation'],['[data-setting="executionInstructions"]','execution'],['[data-setting="verificationInstructions"]','verification'],['[data-project-prompt-select]','promptPurpose'],['[data-project-prompt-body]','promptBody'],['[data-project-prompt-import]','importPrompt']])caption(selector,'workflow.settings.'+key);
    for(const [selector,key]of [['[data-canvas-rules-open]','openRules'],['[data-project-settings-open-map]','openMap']])text(selector,'workflow.settings.'+key);
    if(state.settingsTab==='access'){text('.project-settings-preview strong','workflow.settings.accessTitle');text('.project-settings-preview span','workflow.settings.accessHelp');}
    if(state.settingsTab==='map')text('.project-settings-preview strong','workflow.settings.currentState');
    if(state.settingsTab==='instructions'){
      text('.project-settings-preview strong','workflow.settings.additional');text('.project-settings-preview span','workflow.settings.additionalHelp');text('.project-role-group summary','project.prompt.groupSpecs');
      for(const [role,key]of [['specAuthor','author'],['specCheck','check'],['specAnalyzer','analyzer'],['specEditor','editor'],['specSetCheck','setCheck']])caption('[data-spec-instruction="'+role+'"]','workflow.settings.spec.'+key);
    }
    if(state.settingsTab==='prompts'){
      text('.project-role-group summary','workflow.settings.importDetails');text('[data-project-prompt-save]','workflow.settings.'+(state.pendingPromptBundle?'saveBundle':'savePrompt'));text('.project-settings-preview strong','workflow.settings.bundlePreview');
      const select=form.querySelector('[data-project-prompt-select]');
      for(const option of select?.options||[])option.textContent=promptInfo(option.value,state.promptSnapshot?.entries?.[option.value]||{}).title;
      for(const group of select?.querySelectorAll('optgroup')||[]){const id=group.querySelector('option')?.value;if(id)group.label=promptInfo(id,state.promptSnapshot?.entries?.[id]||{}).group;}
      const description=form.querySelector('.project-settings-list > p.project-settings-help');if(description)description.textContent=promptInfo(state.selectedPromptId||'',state.promptSnapshot?.entries?.[state.selectedPromptId]||{}).description;
      for(const [index,node]of [...form.querySelectorAll('.project-settings-preview > span')].entries()){const item=state.promptBundlePreview?.items[index];if(item)node.textContent=promptInfo(item.promptId).title+' · '+i18n.t('workflow.settings.'+(item.changed?'willChange':'unchanged'));}
      const input=form.querySelector('[data-project-prompt-body]'),entry=state.promptSnapshot?.entries?.[state.selectedPromptId],owner=state.settingsOwner,promptId=state.selectedPromptId,snapshot=state.promptSnapshot;
      if(!state.pendingPromptBundle)void window.CanvasInstructionEditor?.show(input,entry,{current:()=>state.settingsOwner===owner&&state.selectedPromptId===promptId&&state.promptSnapshot===snapshot&&settingsDialog.open&&settingsDialog.contains(input),onError:error=>{const target=form.querySelector('[data-project-settings-error]');if(target)target.textContent=error.message;}});
    }
    if(state.settingsTab==='models'&&state.modelCatalogError)bindModelCatalogWarning(form.querySelector('.project-settings-warning'),i18n);
    i18n.bindMarked(form);
  }
  window.CanvasI18n?.subscribe(()=>localizeWorkflowSettings());
  function renderProjectSettings(){
    const settings=state.settingsDraft;if(!settings)return;const policy=settings.projectCheckPolicy,map=settings.projectMapSettings,finalOn=Boolean(settings.finalVerificationEnabled),hasPlan=settings.planningMode!=="none",hasVerificationPlan=finalOn&&settings.verificationPlanMode!=="none",tabs=state.settingsPanelGroup==="instructions"?[["instructions","Дополнения"],["prompts","Шаблоны ролей"],["screenshots","Снимки"]]:[["models","Модели"],["access","Доступ"],["map","Карта"]];if(!tabs.some(([id])=>id===state.settingsTab))state.settingsTab=tabs[0][0];let body="";
    if(state.settingsTab==="models")body='<div class="project-settings-list"><p class="project-settings-help" data-i18n-key="models.roleSettingsHelp">Для каждой роли можно выбрать свою модель и глубину рассуждения. Быстрые профили эти значения не меняют.</p>'+(state.modelCatalogError?'<p class="project-settings-help project-settings-warning" role="status">Актуальный каталог временно недоступен: '+esc(state.modelCatalogError.diagnostic)+' Сохранённые значения оставлены без изменений.</p>':'')+[["Обсуждение и подготовка","groupDiscussion",["advisor","thinker"]],["Спецификации исполнения","groupSpecs",["specAuthor","specAnalyzer","specEditor"]],["Внедрение и сопровождение","groupExecution",["executor","supervisor","mapBuilder"]],["Проверяющие","groupReviewers",["documentChecker","stepVerifier","finalSpec","finalFunctional","finalUiQuality","finalSafety","finalPerformance"]]].map(([title,key,roles])=>'<details class="project-role-group" open><summary data-i18n-key="project.prompt.'+key+'">'+title+'</summary><div class="settings-model-grid">'+roles.filter(role=>settings.projectRoleProfiles?.[role]).map(role=>{const profile=settings.projectRoleProfiles[role],help=modelRoleHelp[role]||[roleLabels[role],roleLabels[role]],prefix='workflow.roleHelp.'+role;return '<div class="project-settings-profile settings-model-card"><div class="check-role-title" data-i18n-title="'+prefix+'.tooltip" data-i18n-description="'+prefix+'.accessibleDescription"><strong data-i18n-key="project.roles.'+role+'">'+esc(roleLabels[role])+'</strong><small data-i18n-key="'+prefix+'.title">'+esc(help[0])+'</small></div>'+settingsRoleHelp('workflow-'+role,roleLabels[role],help[1])+'<label><span class="sr-only" data-i18n-key="settings.model">Модель</span><select data-profile-role="'+role+'" data-profile-field="modelId" data-i18n-aria-label="'+prefix+'.modelLabel" aria-label="Модель: '+esc(roleLabels[role])+'">'+modelOptions(profile.modelId)+'</select></label><label><span class="sr-only" data-i18n-key="models.reasoningDepth">Глубина рассуждения</span><select data-profile-role="'+role+'" data-profile-field="reasoningEffort" data-i18n-aria-label="'+prefix+'.effortLabel" aria-label="Глубина: '+esc(roleLabels[role])+'">'+reasoningOptions(profile.modelId,profile.reasoningEffort)+'</select></label><button type="button" data-project-role-prompt="'+role+'" data-i18n-title="models.openRoleInstruction" data-i18n-aria-label="models.roleInstruction" title="Открыть инструкцию роли" aria-label="Инструкция роли">≡</button></div>';}).join("")+'</div></details>').join("")+'</div>';
    else if(state.settingsTab==="prompts"){
      const entries=state.promptSnapshot?.entries||{},current=entries[state.selectedPromptId]||{},preview=state.promptBundlePreview?`<article class="project-settings-preview"><strong>Предпросмотр набора</strong>${state.promptBundlePreview.items.map(item=>`<span>${esc(promptInfo(item.promptId).title)} · ${item.changed?"будет изменён":"без изменений"}</span>`).join("")}</article>`:"";
      const groups=new Map();for(const [id,entry]of Object.entries(entries)){const info=promptInfo(id,entry);if(!groups.has(info.group))groups.set(info.group,[]);groups.get(info.group).push({id,info});}
      const info=promptInfo(state.selectedPromptId||"",current);
      body='<div class="project-settings-list"><label>Назначение инструкции<select data-project-prompt-select>'+[...groups].map(([group,items])=>'<optgroup label="'+esc(group)+'">'+items.map(({id,info})=>'<option value="'+esc(id)+'"'+(id===state.selectedPromptId?' selected':'')+'>'+esc(info.title)+'</option>').join("")+'</optgroup>').join("")+'</select></label><p class="project-settings-help">'+esc(info.description)+'</p><label>Текст инструкции<textarea data-project-prompt-body rows="13">'+esc(current.body||"")+'</textarea></label><details class="project-role-group"><summary>Импорт и технические сведения</summary><label>Загрузить текст или набор инструкций<input data-project-prompt-import type="file" accept=".txt,.md,.json"></label><small>'+esc(state.selectedPromptId)+' · '+esc(current.version||"")+'</small></details>'+preview+'<button type="button" data-project-prompt-save>'+(state.pendingPromptBundle?"Сохранить набор":"Сохранить инструкцию")+'</button></div>';
    }else if(state.settingsTab==="process")body=`<div class="project-settings-list"><article class="project-settings-preview"><strong>Профиль: ${esc(label(settings.workflowProfile))}</strong><span>Профиль только расставляет поля процесса; любая ручная правка становится профилем «Свой».</span></article><div class="project-settings-grid"><label>Профиль<select data-setting="workflowProfile">${options(["fast","balanced","deep","custom"],settings.workflowProfile)}</select></label><label>Режим решений<select data-setting="projectAutonomyMode">${options(["USER_LEADS","COLLABORATIVE","AI_LEADS","AUTONOMOUS"],settings.projectAutonomyMode)}</select></label><label>План<select data-setting="planningMode">${options(["none","reuseAccepted","generate"],settings.planningMode)}</select></label><label>Детализация нового плана<select data-setting="planDetail"${settings.planningMode==="generate"?"":" disabled"}>${options(["standard","highGuidance"],settings.planDetail)}</select></label><label>Исполнение<select data-setting="executionMode"${hasPlan?"":" disabled"}>${options(["whole","steps"],settings.executionMode)}</select><small>${hasPlan&&settings.executionMode==="steps"?"Локальная проверка каждого шага обязательна.":"Без отдельной проверки шага."}</small></label><label>Сверка пересечений спецификаций<select data-setting="specConsistencyEnabled"${hasPlan&&settings.executionMode==="steps"?"":" disabled"}>${options(["true","false"],String(Boolean(settings.specConsistencyEnabled)))}</select><small>Дополнительный анализ всего набора перед первым изменением кода.</small></label></div></div>`;
    else if(state.settingsTab==="checks")body=`<div class="project-settings-list"><label>Финальные проверки<select data-setting="finalVerificationEnabled">${options(["true","false"],String(finalOn))}</select><small>${finalOn?"Проверка работоспособности всегда выполняется последней.":"После внедрения дополнительные проверки не запускаются."}</small></label><fieldset${finalOn?"":" disabled"}><legend>Направления проверки</legend>${["SPEC","UI_QUALITY","SAFETY","PERFORMANCE","FUNCTIONAL"].map(check=>`<label><input type="checkbox" data-check="${check}"${(settings.enabledFinalChecks||[]).includes(check)?" checked":""}${check==="FUNCTIONAL"?" disabled":""}> ${esc(label(check))}${check==="FUNCTIONAL"?" · последняя":""}</label>`).join("")}</fieldset><div class="project-settings-grid"><label>Охват<select data-setting="finalCheckScope"${finalOn&&hasPlan?"":" disabled"}>${options(["whole","items"],settings.finalCheckScope)}</select></label><label>Поведение<select data-setting="finalCheckBehavior"${finalOn?"":" disabled"}>${options(["independent_audit","check_and_fix"],settings.finalCheckBehavior)}</select></label><label>Максимум проходов<input type="number" min="1" max="10" data-setting="maxCheckSweeps" value="${esc(settings.maxCheckSweeps)}"${finalOn?"":" disabled"}></label><label>План проверок<select data-setting="verificationPlanMode"${finalOn?"":" disabled"}>${options(["none","reuseAccepted","generate"],settings.verificationPlanMode)}</select></label><label>Выполнение плана проверок<select data-setting="verificationPlanExecutionMode"${hasVerificationPlan?"":" disabled"}>${options(["whole","items"],settings.verificationPlanExecutionMode)}</select></label><label>Участие пользователя<select data-setting="verificationParticipation"${finalOn?"":" disabled"}>${options(["ai","userAndAi"],settings.verificationParticipation)}</select></label></div></div>`;
    else if(state.settingsTab==="instructions")body=`<div class="project-settings-list"><article class="project-settings-preview"><strong>Дополнительные инструкции</strong><span>Пустое поле ничего не добавляет. Базовые строгие инструкции редактируются во вкладке «Шаблоны инструкций».</span></article><label>Подготовка · Ассистент, Мыслитель, техзадание и план<textarea rows="6" data-setting="preparationInstructions">${esc(settings.preparationInstructions||"")}</textarea></label><details class="project-role-group"><summary>Спецификации исполнения</summary>${[["specAuthor","Автор"],["specCheck","Проверка одной"],["specAnalyzer","Анализ пересечений"],["specEditor","Редактор"],["specSetCheck","Проверка набора"]].map(([key,title])=>`<label>${title}<textarea rows="4" data-spec-instruction="${key}">${esc(settings.specRoleInstructions?.[key]||"")}</textarea></label>`).join("")}</details><label>Выполнение · Исполнитель<textarea rows="6" data-setting="executionInstructions">${esc(settings.executionInstructions||"")}</textarea></label><label>Проверка · локальные и финальные проверяющие<textarea rows="6" data-setting="verificationInstructions">${esc(settings.verificationInstructions||"")}</textarea></label></div>`;
    else if(state.settingsTab==="access")body=`<div class="project-settings-list"><article class="project-settings-preview"><strong>Доступ не расширяется задним числом</strong><span>Начатая операция сохраняет свои настройки. Проверяющие с доступом только для чтения не получают права записи.</span></article><div class="project-settings-grid"><label>Вспомогательные агенты<select data-setting="helperAgents">${options(["forbidden","allowed"],settings.helperAgents)}</select></label><label>Область записи<select data-setting="accessMode">${options(["projectWrite","fullComputer"],settings.accessMode)}</select></label><label>Правила проекта и работников<button type="button" class="project-mode-button" data-canvas-rules-open="project-workflow" data-canvas-rules-project="${esc(state.binding?.projectId||window.desktopAPI?.workspace?.binding?.()?.projectId||'')}">Открыть правила</button></label></div></div>`;
    else if(state.settingsTab==="screenshots")body=`<div class="project-settings-list"><label>Режим<select data-setting="screenshotMode">${options(["off","relevant","required"],settings.screenshotMode)}</select></label><label>Политика снимков<textarea rows="9" data-setting="screenshotInstructions">${esc(settings.screenshotInstructions||"")}</textarea></label></div>`;
    else body=`<div class="project-settings-list"><label>Обновление карты<select data-map="enabled">${options(["true","false"],String(map.enabled))}</select></label><label>После завершения внедрения<select data-map="runAfterComplete"${map.enabled?"":" disabled"}>${options(["true","false"],String(map.runAfterComplete))}</select></label><article class="project-settings-preview"><strong>Текущее состояние</strong><span>${esc(label(state.overview?.project?.map?.status||"выключена"))}</span></article>${state.overview?.project?.map?.status==="COMPLETE"?'<button type="button" data-project-settings-open-map>Открыть карту идей</button>':""}</div>`;
    settingsDialog.innerHTML=`<form method="dialog" class="settings-tabbed-form" data-workflow-settings-form><header><div><h2>${state.settingsPanelGroup==="instructions"?"Инструкции":"Модели и доступ"}</h2><small>${settings.settingsLocked?"Снимок принятого запуска. Для другого поручения создайте новую задачу.":settings.settingsScope==="task-preparation"?"Только для этой задачи; настройки проекта не изменяются.":"Изменения применяются к следующей незапущенной операции."}</small></div><button value="cancel" aria-label="Закрыть">×</button></header><nav class="project-settings-tabs">${tabs.map(([id,label])=>`<button type="button" data-settings-tab="${id}" class="${id===state.settingsTab?"active":""}">${label}</button>`).join("")}</nav><section class="project-settings-body">${body}</section><footer><span class="project-settings-inline-error" data-project-settings-error role="alert"></span><button value="cancel">Отмена</button><button type="button" class="primary" data-project-settings-save>Сохранить настройки</button></footer></form>`;
    window.SidebarPanels.compactModels(settingsDialog);
    localizeWorkflowSettings();
    if(settings.settingsLocked)for(const field of settingsDialog.querySelectorAll(".project-settings-body input,.project-settings-body select,.project-settings-body textarea,.project-settings-body button,[data-project-settings-save]"))field.disabled=true;
  }
  function projectSettingChange(element){
    const raw=element.value,value=element.type==="number"?Number(raw):["true","false"].includes(raw)?raw==="true":raw,settings=state.settingsDraft;if(!settings)return;
    if(element.dataset.setting)settings[element.dataset.setting]=value;if(element.dataset.specInstruction){settings.specRoleInstructions=settings.specRoleInstructions||{};settings.specRoleInstructions[element.dataset.specInstruction]=value;}if(element.dataset.policy)settings.projectCheckPolicy[element.dataset.policy]=value;if(element.dataset.map)settings.projectMapSettings[element.dataset.map]=value;if(element.dataset.profileRole){const profile=settings.projectRoleProfiles[element.dataset.profileRole];profile[element.dataset.profileField]=value;if(element.dataset.profileField==="modelId"){profile.reasoningEffort=preferredReasoningEffort(value,profile.reasoningEffort);const effort=element.closest(".settings-model-card")?.querySelector('[data-profile-field="reasoningEffort"]');if(effort){effort.innerHTML=reasoningOptions(value,profile.reasoningEffort);effort.value=profile.reasoningEffort;}}}
    if(element.dataset.check){const checks=new Set(settings.enabledFinalChecks||[]);element.checked?checks.add(element.dataset.check):checks.delete(element.dataset.check);checks.add("FUNCTIONAL");settings.enabledFinalChecks=["SPEC","UI_QUALITY","SAFETY","PERFORMANCE","FUNCTIONAL"].filter(check=>checks.has(check));}
    const key=element.dataset.setting;if(key==="planningMode"&&value==="none"){settings.executionMode="whole";settings.finalCheckScope="whole";}if(key==="finalVerificationEnabled"&&!value){settings.enabledFinalChecks=[];settings.verificationPlanMode="none";}if(key==="finalVerificationEnabled"&&value){settings.enabledFinalChecks=[...new Set([...(settings.enabledFinalChecks||[]),"FUNCTIONAL"])];}if(element.dataset.map==="enabled"&&!value)settings.projectMapSettings.runAfterComplete=false;
    if(["workflowProfile","planningMode","executionMode","finalVerificationEnabled","verificationPlanMode"].includes(key)||element.dataset.map==="enabled")renderProjectSettings();
  }
  function projectSettingsChanges(before,after){
    const changes={},nested=new Set(["specRoleInstructions","projectRoleProfiles","projectMapSettings","projectCheckPolicy"]),managed=new Set(["settingsScope","settingsTaskId","settingsLocked","projectDefaultsRevision","projectSettingsRevision","projectAutonomyModeRevision","savedCustomPolicy","usePlan","stepCheckEnabled","verificationPlanEnabled","projectPlanDetailProfile","localStepCheck"]);
    for(const [key,value] of Object.entries(after||{})){
      if(managed.has(key)||JSON.stringify(value)===JSON.stringify(before?.[key]))continue;
      if(key==="enabledFinalChecks"){
        const old=new Set(before?.[key]||[]),current=new Set(value||[]);changes.finalCheckChanges={add:[...current].filter(item=>!old.has(item)),remove:[...old].filter(item=>!current.has(item))};
      }else if(nested.has(key)){
        const previous=before?.[key]||{},fields={};for(const [field,next] of Object.entries(value||{})){
          if(JSON.stringify(next)===JSON.stringify(previous[field]))continue;
          if(key==="projectRoleProfiles"){
            const changed={};for(const [name,part] of Object.entries(next||{}))if(JSON.stringify(part)!==JSON.stringify(previous[field]?.[name]))changed[name]=part;
            if(Object.keys(changed).length)fields[field]=changed;
          }else fields[field]=next;
        }if(Object.keys(fields).length)changes[key]=fields;
      }else changes[key]=value;
    }return changes;
  }
  async function saveProjectSettings(){
    const owner=state.settingsOwner;
    if(!owner||state.projectSession?.projectCenterSessionId!==owner){
      throw Object.assign(new Error("Откройте настройки текущего проекта заново."),{code:"PROJECT_SETTINGS_OWNER_CHANGED"});
    }
    const draftAtRequest=state.settingsDraft,submitted=structuredClone(draftAtRequest),changes=projectSettingsChanges(state.settingsBaseline,submitted);
    if(Object.keys(changes).length){
      const saved=await projectApi.patchSettings(owner,{changes,expectedSettingsRevision:state.settingsBaseline.projectSettingsRevision,...(submitted.settingsTaskId?{taskId:submitted.settingsTaskId}:{})});
      if(state.settingsOwner!==owner||state.settingsDraft!==draftAtRequest||submitted.settingsTaskId&&state.selectedTaskId!==submitted.settingsTaskId)return;
      state.settingsConfirmed=saved;
      if(JSON.stringify(state.settingsDraft)!==JSON.stringify(submitted)){
        state.settingsBaseline=structuredClone(saved);
        state.settingsDraft.projectSettingsRevision=saved.projectSettingsRevision;
        labels.settingsNotice(settingsDialog.querySelector("[data-project-settings-error]"),"Сохранено. В форме есть новые несохранённые изменения.","workflow.settings.notice.savedNewEdits");
        return;
      }
      state.settingsDraft=saved;
    }
    futureSettings.value=null;futureSettings.error=null;settingsDialog.close();await loadWorkflow({taskId:state.selectedTaskId,documentId:state.selectedDocumentId});
  }
  async function saveQuickProjectSettings(patch){
    if(!state.projectSession||!state.settingsDraft)return;
    const current=state.settingsConfirmed||state.settingsDraft,owner=state.projectSession.projectCenterSessionId,taskAtSave=state.selectedTaskId;renderWorkflow();
    try{const saved=await projectApi.patchSettings(owner,{changes:patch,expectedSettingsRevision:current.projectSettingsRevision,...(current.settingsTaskId?{taskId:current.settingsTaskId}:{})});if(state.projectSession?.projectCenterSessionId!==owner||state.selectedTaskId!==taskAtSave)return;state.settingsConfirmed=saved;state.settingsDraft=saved;renderWorkflow();}
    catch(error){if(state.projectSession?.projectCenterSessionId===owner&&state.selectedTaskId===taskAtSave){state.settingsDraft=state.settingsConfirmed;renderWorkflow();restoreRejectedQuickValues("selected",state.settingsConfirmed,patch);}throw error;}
  }
  function queueQuickProjectSettings(patch){
    const sessionId=state.projectSession?.projectCenterSessionId,taskId=state.selectedTaskId,owner=viewOwner,prior=quickSettingsSave.catch(()=>{});
    const intent={sessionId,taskId,owner,changes:typeof patch==="function"?patch(state.settingsDraft):patch};selectedQuickEdits.push(intent);renderWorkflow();
    const next=prior.then(()=>state.projectSession?.projectCenterSessionId===sessionId&&state.selectedTaskId===taskId&&viewOwner===owner?saveQuickProjectSettings(intent.changes):null).finally(()=>{const index=selectedQuickEdits.indexOf(intent);if(index>=0)selectedQuickEdits.splice(index,1);if(state.kind==='project-workflow'&&viewOwner===owner&&state.projectSession?.projectCenterSessionId===sessionId&&state.selectedTaskId===taskId)renderWorkflow();});quickSettingsSave=next;return next;
  }
  settingsDialog.addEventListener("close",()=>{
    if(!state.settingsOwner)return;
    state.settingsOwner=null;state.settingsBaseline=null;
    if(state.kind==="project-workflow"){state.settingsDraft=state.settingsConfirmed;renderWorkflow();}
  });
  async function saveProjectPrompt(){
    const sessionId=state.projectSession.projectCenterSessionId,taskId=state.settingsDraft?.settingsTaskId||null,request={expectedPromptRevision:state.promptSnapshot.revision,...(taskId?{taskId}:{})};
    const input=settingsDialog.querySelector('[data-project-prompt-body]'),entry=state.promptSnapshot?.entries?.[state.selectedPromptId];
    if(!state.pendingPromptBundle&&input&&(window.CanvasInstructionEditor?.unchanged(input)||input.value===entry?.body))return;
    const body=input?(window.CanvasInstructionEditor?.saveBody(input)??input.value):'';
    const snapshot=state.pendingPromptBundle?await projectApi.savePromptBundle(sessionId,{...request,bundle:state.pendingPromptBundle}):await projectApi.savePrompt(sessionId,{...request,promptId:state.selectedPromptId,body});
    if(state.settingsOwner!==sessionId||(state.settingsDraft?.settingsTaskId||null)!==taskId)return;
    const confirmed=await projectApi.settings(sessionId,taskId);if(state.settingsOwner!==sessionId||(state.settingsDraft?.settingsTaskId||null)!==taskId)return;
    state.promptSnapshot=snapshot;state.pendingPromptBundle=null;state.promptBundlePreview=null;state.settingsConfirmed=confirmed;state.settingsBaseline=structuredClone(confirmed);state.settingsDraft={...state.settingsDraft,projectSettingsRevision:confirmed.projectSettingsRevision,projectCheckPolicy:{...state.settingsDraft.projectCheckPolicy,promptSelectionRevision:confirmed.projectCheckPolicy.promptSelectionRevision}};renderProjectSettings();
  }
  async function importProjectPrompt(file){const text=await file.text();if(/\.json$/iu.test(file.name)){const bundle=JSON.parse(text);state.promptBundlePreview=await projectApi.previewPromptBundle(state.projectSession.projectCenterSessionId,{expectedPromptRevision:state.promptSnapshot.revision,bundle,...(state.settingsDraft?.settingsTaskId?{taskId:state.settingsDraft.settingsTaskId}:{})});state.pendingPromptBundle=bundle;renderProjectSettings();return;}state.pendingPromptBundle=null;state.promptBundlePreview=null;const body=settingsDialog.querySelector("[data-project-prompt-body]");if(body)body.value=text;}

  function currentTaskDraft(){
    const document=state.documents.find(item=>item.scope==="advisor"&&item.relativePath==="CURRENT_TASK.json"&&item.available!==false);
    if(!document?.content)return null;
    try{const value=JSON.parse(document.content);return value?.schemaVersion==="CurrentTask.v1"?value:null;}catch(_){return null;}
  }
  const transferStages=Object.freeze({
    EXECUTION:["execution","сразу Исполнитель"],
    PLAN:["plan","создание плана"],
    TECH:["technical","техническая подготовка"]
  });
  function workflowTransferPresentation(preview,task){
    if(preview?.kind!=="idea-implementation-handoff"){
      return task?.transferRevision>0?{actionKey:"chat.resend",actionLabel:"Дослать Мыслителю"}:
        {actionKey:"chat.transfer",actionLabel:"Передать Мыслителю"};
    }
    if(!preview.canStart)return {actionKey:"transfer.unavailable",actionLabel:"Запуск недоступен",
      previewKey:"transfer.checkMaterials",previewLabel:"Проверьте материалы задачи.",diagnostic:preview.errorMessage};
    const stage=Object.hasOwn(transferStages,preview.firstStage)?transferStages[preview.firstStage]:null;
    const action=preview.firstStage==="EXECUTION"?{actionKey:"chat.startImplementation",actionLabel:"Начать внедрение"}:
      {actionKey:"chat.transfer",actionLabel:"Передать Мыслителю"};
    return {...action,previewKey:stage?"transfer.stage."+stage[0]:null,previewLabel:stage?.[1]||preview.routeLabel};
  }
  function localizeTransferDialog(){
    const form=transferDialog.querySelector("[data-transfer-form]"),target=transferTarget;
    const i18n=window.CanvasI18n;
    if(!form||!target||!i18n?.getState().applied)return;
    for(const control of form.querySelectorAll("[data-transfer-caption]"))workflowBind(control,control.dataset.transferCaption);
    workflowBind(form.querySelector("[data-transfer-close]"),"action.close",{attribute:"aria-label"});
    if(target.defaultResult!==null&&form.elements.expectedResult.value===target.defaultResult){
      const input=form.elements.expectedResult,value=i18n.t("workflow.view.transfer.defaultResult");
      if(input.value!==value){
        const range=document.activeElement===input?[input.selectionStart,input.selectionEnd,input.selectionDirection]:null;
        input.value=value;
        if(range)input.setSelectionRange(...range);
      }
      target.defaultResult=value;
    }
  }
  window.CanvasI18n?.subscribe(localizeTransferDialog);
  function openTransferDialog(){
    const task=state.detail?.task,session=state.projectSession;
    if(!task||!session||transferDialog.open)return;
    const prepared=currentTaskDraft()||{},resend=task.transferRevision>0;
    const expectedResult=prepared.expectedResult||"Проект внедрён и проверен";
    transferTarget={sessionId:session.projectCenterSessionId,taskId:task.taskId,defaultResult:prepared.expectedResult?null:expectedResult};
    const actionKey=resend?"workflow.view.chat.resend":"workflow.view.chat.transfer";
    const actionLabel=resend?"Дослать Мыслителю":"Передать Мыслителю";
    const caption=(key,label)=>`<span data-transfer-caption="${key}">${esc(label)}</span>`;
    const label=(key,text)=>caption("workflow.view.transfer."+key,text);
    const routeNames={PROJECT:"Проектный",DIRECT:"Напрямую"};
    const routes=Object.entries(routeNames).map(([route,name])=>`<option value="${route}"
      data-transfer-caption="workflow.view.transfer.route.${route}"${state.nextTransferRoute===route?" selected":""}>${name}</option>`).join("");
    transferDialog.returnValue="";
    transferDialog.innerHTML=`<form method="dialog" data-transfer-form><header><div><h2>${caption(actionKey,actionLabel)}</h2>
      <small>${prepared.schemaVersion?label("prepared","Заполнено из текущего CURRENT_TASK. "):""}
        ${resend?label("next","Canvas зафиксирует текущие документы Ассистента и создаст следующую ревизию работы."):
          label("first","Canvas зафиксирует текущие документы Ассистента и создаст первую ревизию работы.")}</small></div>
      <button value="cancel" formnovalidate data-transfer-close aria-label="Закрыть">×</button></header>
      <div class="project-settings-grid"><label>${label("route","Маршрут")}<select name="route">${routes}</select></label>
      <label>${label("result","Ожидаемый результат")}<input name="expectedResult" value="${esc(expectedResult)}" required></label></div>
      <label>${label("title","Название задачи")}<input name="title" value="${esc(prepared.title||task.title||"")}" required></label>
      <label>${label("instruction","Что требуется выполнить")}<textarea name="instruction" rows="5" required>${esc(prepared.instruction||task.intent||"")}</textarea></label>
      <details class="project-transfer-details"><summary>${label("details","Материалы и защищаемые ограничения")}</summary>
      <label>${label("materials","Материалы, по одному пути или идентификатору на строку")}<textarea name="materials" rows="3">${esc((prepared.materials||[]).join("\n"))}</textarea></label>
      <label>${label("protect","Что необходимо защитить, по одному пункту на строку")}<textarea name="protect" rows="3">${esc((prepared.protect||[]).join("\n"))}</textarea></label></details>
      <article class="project-settings-preview"><strong>${label("route.PROJECT",routeNames.PROJECT)}</strong>
      ${label("projectHelp","Мыслитель использует принятые документы либо готовит недостающие TECH/PLAN строго по текущим настройкам.")}
      <strong>${label("route.DIRECT",routeNames.DIRECT)}</strong>
      ${label("directHelp","Короткая передача Исполнителю без TECH/PLAN. Если финальный контур выключен, после внедрения проверок не будет.")}</article>
      <footer><button value="cancel" formnovalidate>${caption("action.cancel","Отмена")}</button>
      <button value="transfer" class="primary">${caption(actionKey,actionLabel)}</button></footer></form>`;
    transferDialog.querySelector("[name=expectedResult]").addEventListener("input",()=>{if(transferTarget)transferTarget.defaultResult=null;});
    localizeTransferDialog();
    transferDialog.showModal();
  }
  function submitTransfer(form){
    const target=transferTarget;
    transferTarget=null;
    if(!target||state.projectSession?.projectCenterSessionId!==target.sessionId||state.detail?.task?.taskId!==target.taskId){
      return Promise.reject(workspaceError("workflow.view.transfer.ownerChanged","Выбор задачи изменился. Откройте передачу заново."));
    }
    const data=new FormData(form),route=String(data.get("route")||"PROJECT");
    state.nextTransferRoute=route;
    persist();
    return workflowCommand("TRANSFER_TO_WORK",{route,title:String(data.get("title")||"").trim(),
      instruction:String(data.get("instruction")||"").trim(),expectedResult:String(data.get("expectedResult")||"").trim(),
      materials:lines(data.get("materials")),protect:lines(data.get("protect"))});
  }

  // Preparation is UI state until the first message or explicit start.
  // It is scoped to the project and never starts a worker by being displayed.
  const checkActionPending=new Set();
  const checkDraftSaves=new Map(),checkCreations=new Map();
  const checkDraftSaveFor=root=>checkDraftSaves.get(root)||Promise.resolve();
  function trackCheckDraftSave(root,save){checkDraftSaves.set(root,save);void save.then(()=>{if(checkDraftSaves.get(root)===save)checkDraftSaves.delete(root);},()=>{});return save;}
  function checkOperation(){
    const root=state.checkOverview?.projectRoot,preparation=checkInput();
    return {root,owner:viewOwner,binding:{...viewBinding},session:state.checkSession,preparation,input:structuredClone(preparation),draftSave:checkDraftSaveFor(root)};
  }
  const checkOperationVisible=operation=>state.kind==="project-checks"&&viewOwner===operation.owner&&state.checkOverview?.projectRoot===operation.root;
  const checkPendingActions=new Set(),checkPendingMessages=new Set();
  const checkOwner=(id=state.checkSession?.sessionId)=>state.checkOverview?.projectRoot+":"+(id||"preparation");
  const checkComposerDrafts=new Map(),checkDisclosures=new Map();
  const checkDraftKey=()=> "vsc-check-preparation-v1:"+state.checkOverview?.projectRoot;
  function checkInput(session=state.checkSession){
    if(!session){
      if(!state.checkPreparation){
        let saved;try{saved=JSON.parse(localStorage.getItem(checkDraftKey())||"null");}catch(_){}
        const catalog=state.checkOverview?.checkers||[];
        state.checkPreparation={mode:"structured",scopeStrategy:"whole",scopeKind:"whole-project",capsuleIds:[],groupIds:[],title:"Проверка проекта",instruction:"Проверить проект на корректность, надёжность, безопасность и существенные проблемы.",comments:"",checkerIds:catalog.filter(x=>["security","performance","reliability"].includes(x.checkerId)).map(x=>x.checkerId),totalPasses:2,participationMode:"collaborative",permissionMode:"review-required",reviewPolicyDefault:"automatic",specConsistencyEnabled:false,finalChecksEnabled:true,allowedMethods:["static-read"],exclusions:[],protectedPaths:[],attachments:[],dataClasses:["synthetic"],retryBudget:2,...saved};
      }
      return state.checkPreparation;
    }
    return {...session.setup,title:session.title,instruction:session.instruction,mode:session.mode,scopeStrategy:session.scopeStrategy||"whole",scopeKind:session.scope.kind,capsuleIds:session.scope.capsuleIds||[],groupIds:session.scope.groupIds||[],checkerIds:(session.checkerSnapshots||[]).map(x=>x.checkerId),totalPasses:session.semanticBranches?.passesPerBranch||session.quickSeries?.totalPasses||2,reviewPolicyDefault:session.reviewPolicyDefault||"automatic"};
  }
  function saveCheckPreparation(){localStorage.setItem(checkDraftKey(),JSON.stringify(state.checkPreparation));}
  function rememberCheckLayout(){
    for(const pane of [left,right])for(const node of pane.querySelectorAll("details[data-check-disclosure]"))checkDisclosures.set(node.dataset.checkDisclosure,node.open);
    const input=chat.querySelector("[data-check-chat-form] textarea");
    if(input)checkComposerDrafts.set(chat.dataset.checkOwner,input.value);
  }
  function checkGroup(id,title,body,open=true,hint=""){
    let saved;try{saved=localStorage.getItem("vsc-check-group:"+id);}catch(_){}
    const expanded=checkDisclosures.has(id)?checkDisclosures.get(id):saved===null||saved===undefined?open:saved==="true";
    return '<details class="check-group" data-check-disclosure="'+id+'"'+(expanded?' open':'')+'><summary><span>'+title+'</span>'+(hint?'<small>'+esc(hint)+'</small>':'')+'</summary><div class="check-group-body">'+body+'</div></details>';
  }
  function checkSelect(name,title,values,value,disabled=false){
    return '<label class="check-field"><span>'+title+'</span><select data-check-edit="'+name+'"'+(disabled?' disabled':'')+'>'+values.map(([id,text])=>'<option value="'+id+'"'+(String(value)===String(id)?' selected':'')+'>'+text+'</option>').join("")+'</select></label>';
  }
  function checkToggle(name,title,on,disabled=false){
    return '<label class="check-toggle"><input type="checkbox" data-check-edit="'+name+'"'+(on?' checked':'')+(disabled?' disabled':'')+'><span>'+title+'</span></label>';
  }
  function checkControls(session){
    if(checkPendingActions.has(checkOwner()))return '<span role="status">Выполняем команду…</span>';
    if(checkPendingMessages.has(checkOwner()))return '<span role="status">Ассистент отвечает…</span>';
    if(session?.readOnly)return '<span>Сохранённый результат · только чтение</span>';
    if(!session||["draft","reviewing-check-brief"].includes(session.phase))return '<button type="button" class="primary" data-check-ui-command="start-project-check">Начать проверку</button>';
    if(session.pauseRequestedAt||session.stopRequestedAt)return '<span role="status">Завершается текущая операция…</span>';
    if(session.phase==="paused")return '<button type="button" class="primary" data-check-ui-command="resume">Продолжить</button><button type="button" data-check-ui-command="stop">Остановить</button>';
    if(session.phase==="stopped"&&session.suspendedPendingRun)return '<button type="button" class="primary" data-check-ui-command="resume">Продолжить</button>';
    if(session.phase==="attention"&&session.error?.code==="usage_limit_exceeded"&&session.suspendedPendingRun)return '<button type="button" class="primary" data-check-ui-command="resume">Продолжить после восстановления доступа</button>';
    if(session.pendingRun)return '<button type="button" data-check-ui-command="pause">Пауза</button><button type="button" data-check-ui-command="stop">Остановить</button>';
    if(session.phase==="reviewing-findings")return '<button type="button" class="primary" data-check-ui-command="start-project-fix">Начать исправление</button>';
    return '<span>'+checkPhaseMarkup(session.phase)+'</span>';
  }

  const checkViewFallbacks={"role.check-advisor-preparation":"Ассистент · подготовка","role.check-advisor-findings-review":"Ассистент · согласование","role.checker":"Проверяющий","role.finding-grouping":"Группировка находок","role.fix-analysis":"Анализ исправлений","role.fix-planning":"План исправлений","role.fix-execution":"Исполнитель","role.step-check":"Контроль шага","role.quick-check":"Быстрый проход","role.scope-analysis":"Анализ охвата","role.semantic-analysis":"Смысловые части","role.visual-check":"Визуальная проверка","work.retry":"Повтор проверки · {title}","work.fix":"Исправление · {title}","work.stopped":"Остановлено на этапе: {phase}","state.working":"В работе","state.completed":"Завершён","state.paused":"Пауза","state.stopped":"Остановлен","state.attention":"Требует внимания","state.recovery-required":"Требует восстановления","state.unknown":"Состояние не указано","branch.pending":"Ожидает","branch.running":"В работе","branch.complete":"Завершена","branch.attention":"Требует внимания","branch.waiting-permission":"Ожидает разрешения","branch.unknown":"Состояние неизвестно","branch.passes":"{state} · {count}/{total} проходов","branch.reauditing":"Перепроверяется","branch.auditing":"Проверяется","branch.noResults":"Нет результатов критериев","branch.findings":"Есть находки","branch.checked":"Проверена","branch.criteria":"{state} · {count}/{total} критериев","chooseThread":"Выберите разговор для просмотра.","openCenter":"Открыть в центре","refresh":"Обновить","who.user":"Вы","who.assistant":"Ответ","who.system":"Сообщение","noMessages":"Сохранённых сообщений пока нет.","historyFilter":"Тип записей истории","historyEmpty":"История ещё не загружена или записей пока нет.","earlier":"Раньше","new":"новое","newSuffix":" · новое","query":"Поиск проверок","queryPlaceholder":"Поиск проверок…","filter":"Состояние проверок","category.all":"Все","category.working":"В работе","category.waiting":"Ожидают","category.paused":"На паузе","category.attention":"Внимание","category.finished":"Завершены","categoryCount":"{category} · {count}","chatQuery":"Поиск разговоров","chatQueryPlaceholder":"Поиск разговоров…","participant":"Участник","allParticipants":"Все участники","chatFilter":"Состояние разговоров","chat.all":"Все разговоры","chat.new":"С новым","chat.working":"В работе","chat.completed":"Завершённые","noReply":"Ответ ещё не получен","configured":"Настройка: ","noModel":"Модель не указана","noConversations":"Состоявшиеся разговоры появятся здесь.","retry":"Повторить","loading":"Загрузка… Остальные вкладки доступны.","centralThread":"Разговор проверки","assistant":"Ассистент","observe":"Просмотр сохранённого разговора. Работа участника продолжается независимо.","loadingThread":"Загружается разговор…","filterType.all":"Все записи","filterType.message":"Сообщения","filterType.file":"Файлы","filterType.check":"Проверки","filterType.error":"Ошибки","filterType.control":"Управление","selectedSettings":"Настройки выбранной проверки","rightTabs":"Правая панель проверки","fileCount":"{count} файлов","semanticSections":"Смысловые части","analysisContinues":"Анализ ещё идёт","preparingSections":"Анализатор готовит части.","phase.draft":"Подготовка с Ассистентом","phase.reviewing-check-brief":"Уточнение задания","phase.preparing-check":"Предпроверка материалов","phase.mapping-scope":"Построение охвата","phase.analyzing-parts":"Смысловое разделение","phase.reviewing-scope":"Проверка охвата","phase.reviewing-plan":"Проверка плана","phase.waiting-permission":"Ожидает разрешения","phase.auditing":"Проверка","phase.paused":"Пауза","phase.complete":"Завершено","phase.attention":"Требует внимания","phase.stopped":"Остановлено","phase.reviewing-audit":"Разбор находок","phase.reviewing-findings":"Согласование находок","phase.grouping-fixes":"Группировка находок","phase.deep-fix-analysis":"Анализ исправлений","phase.reviewing-fix-plan":"План исправлений","phase.preparing-fix-specifications":"Подготовка спецификаций","phase.preparing-campaign":"Подготовка исправлений","phase.fixing":"Исправление","phase.integration-verify":"Интеграционная проверка","phase.reauditing":"Финальная перепроверка","phase.recovery-required":"Требуется восстановление","sessions":"Проверки проекта","prepareOther":"Подготовить другую проверку","noSessions":"Запуски появятся здесь после начала работы.","attentionSuffix":" · требуется внимание","chatDiscuss":"Обсудите границы, запреты и ожидаемые доказательства до старта.","chatProgress":"Сообщения появятся по ходу проверки.","chatPlaceholder":"Коротко уточните, что проверять и что не трогать…","chatAddendum":"Добавление к следующему проходу…","chatAttach":"Прикрепить материалы проверки","chatNavigation":"Проверка проекта","chatDraft":"Подготовка проверки","proposalReject":"Отклонить","proposalAccept":"Принять","mode.quick":"Быстрая","mode.semantic":"По смысловым частям","mode.structured":"Пошаговая"};
  function checkViewSpan(key,args={}){const fallback=checkViewFallbacks[key];if(fallback===undefined)throw Error('Unknown check observation caption '+key);return '<span data-check-view="'+esc(key)+'" data-check-view-args="'+esc(JSON.stringify(args))+'">'+esc(fallback.replace(/\{(\w+)\}/g,(_,name)=>String(args[name]??'')))+'</span>';}
  function checkEnumMarkup(value){return labels.valueKey?.(value)?'<span data-check-enum="'+esc(value)+'">'+esc(label(value))+'</span>':esc(label(value));}
  function checkPhaseMarkup(phase){return Object.hasOwn(checkViewFallbacks,'phase.'+phase)?checkViewSpan('phase.'+phase):esc(phase||'—');}
  function checkRoleMarkup(role){return Object.hasOwn(window.ProjectCheckObservation.roles,role)?checkViewSpan('role.'+role):role?esc(role):checkViewSpan('participant');}
  function localizeCheckPresentation(){
    const i18n=window.CanvasI18n;if(state.kind!=='project-checks'||!i18n?.getState().applied)return;
    for(const scope of [left,right,chat,canvas])for(const node of scope.querySelectorAll('[data-check-view]')){if(node.closest('.codex-message [data-check-opaque],.check-opaque-content,[contenteditable]'))continue;const key=node.dataset.checkView;if(Object.hasOwn(checkViewFallbacks,key))workflowBind(node,'checks.observation.'+key,{args:JSON.parse(node.dataset.checkViewArgs||'{}')});}
    localizeJournalEntries(right);
    localizeCommandOutcomes(chat);
    workflowBind(right.querySelector("[data-check-report-disclaimer]"),"aux.workflowCenter.reportDisclaimer");
    for(const notice of right.querySelectorAll("[data-check-observation-notice]")){
      workflowBind(notice,"checks.observation.notice."+notice.dataset.checkObservationNotice);
    }
    for(const scope of [right,canvas,dialog])localizeCheckEvidence(scope);
    for(const scope of [right,dialog])localizeCheckMethodFields(scope);
    const reviewActions={'start-campaign':'startBaseline','prepare-campaign':'prepareBaseline','transition-structured':'transitionStructured','pin-report':state.checkSession?.report?.pinned?'unpinReport':'pinReport'};for(const [action,key]of Object.entries(reviewActions))for(const button of right.querySelectorAll('[data-project-check-action="'+action+'"]'))workflowBind(button,'checks.review.'+key);for(const button of right.querySelectorAll('[data-project-check-action="finish-analysis"]'))workflowBind(button,'checks.review.'+(button.disabled?'answerFirst':'finishAnalysis'));
    for(const node of right.querySelectorAll('[data-group-reason]')){workflowBind(node,'checks.review.reasonPlaceholder',{attribute:'placeholder'});workflowBind(node,'checks.review.reasonPlaceholder',{attribute:'aria-label'});}for(const node of right.querySelectorAll('[data-decision-text]')){
      const key='checks.review.'+(node.dataset.checkDecisionQuestion==='true'?'decisionAnswers':'decisionOptional');
      workflowBind(node,key,{attribute:'placeholder'});
      workflowBind(node,key,{attribute:'aria-label'});
    }for(const node of right.querySelectorAll('[data-check-disclosure="recovery"]>summary>span'))workflowBind(node,'checks.review.recoveryGroup');
    for(const node of right.querySelectorAll('[data-check-byte-value]'))node.textContent=bytes(node.dataset.checkByteValue);
    for(const scope of [right,chat,canvas,left])for(const node of scope.querySelectorAll('[data-check-work]')){if(node.closest('.check-opaque-content,[data-check-opaque],[contenteditable]'))continue;workflowBind(node,'checks.work.'+node.dataset.checkWork,{args:JSON.parse(node.dataset.checkWorkArgs||'{}')});}for(const node of right.querySelectorAll('[data-check-enum]')){const key=labels.valueKey?.(node.dataset.checkEnum);if(key)workflowBind(node,key);}for(const node of right.querySelectorAll('[data-check-filter="query"]')){workflowBind(node,'checks.work.query',{attribute:'aria-label'});workflowBind(node,'checks.work.queryPlaceholder',{attribute:'placeholder'});}for(const node of right.querySelectorAll('[data-check-disclosure="filters"]>summary>span'))workflowBind(node,'checks.work.filters');for(const node of right.querySelectorAll('[data-finding-disposition]'))if(['active','false-positive','deferred','excluded'].includes(node.dataset.findingDisposition))workflowBind(node,'checks.work.disposition.'+node.dataset.findingDisposition);
    for(const scope of [right,chat,canvas,left])for(const node of scope.querySelectorAll('[data-check-review]')){if(node.closest('.check-opaque-content,[data-check-opaque],[contenteditable]'))continue;workflowBind(node,'checks.review.'+node.dataset.checkReview,{args:JSON.parse(node.dataset.checkReviewArgs||'{}')});}
    const bind=(scope,selector,key,attribute=null,args={})=>{for(const node of scope.querySelectorAll(selector))workflowBind(node,'checks.observation.'+key,{attribute,args});};
    bind(left,'[data-check-selected-settings]>summary','selectedSettings');
    bind(left,'[data-check-disclosure="sessions"]>summary>span','sessions');bind(left,'[data-check-prepare]','prepareOther');bind(left,'[data-check-disclosure="sessions"] .check-help','noSessions');
    for(const node of left.querySelectorAll('[data-check-session-control]')){const key={pause:'action.pause',stop:'checks.controls.stop',resume:'action.resume'}[node.dataset.checkSessionControl];if(key)workflowBind(node,key);}
    if(state.checkSession){const node=left.querySelector('.check-control-status');if(node&&Object.hasOwn(checkViewFallbacks,'phase.'+state.checkSession.phase))workflowBind(node,'checks.observation.phase.'+state.checkSession.phase);}
    for(const node of left.querySelectorAll('[data-check-session-time]')){const date=new Date(node.dataset.checkSessionTime);if(Number.isFinite(+date))node.textContent=i18n.formatDate(date,{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});}
    const advisorPhase=!state.checkSession||['draft','reviewing-check-brief','reviewing-findings'].includes(state.checkSession.phase);bind(chat,'.project-mode-chat-history>.project-mode-empty',advisorPhase?'chatDiscuss':'chatProgress');bind(chat,'[data-check-chat-form] textarea[name="message"]',advisorPhase?'chatPlaceholder':'chatAddendum','placeholder');bind(chat,'[data-check-proposal="reject"]','proposalReject');bind(chat,'[data-check-proposal="accept"]','proposalAccept');bind(chat,'.shared-chat-role-label','assistant');bind(chat,'[data-check-chat-create]','prepareOther','title');bind(chat,'[data-check-chat-create]','prepareOther','aria-label');bind(chat,'[data-check-chat-attach]','chatAttach','title');bind(chat,'[data-check-chat-attach]','chatAttach','aria-label');bind(chat,'.shared-chat-task-selector','chatNavigation','title');bind(chat,'.shared-chat-task-selector','chatNavigation','aria-label');bind(chat,'.shared-chat-task-selector option[value=""]','chatDraft');const send=chat.querySelector('[data-check-chat-form] [type="submit"]');if(send){send.dataset.i18nSendKey='action.send';window.SharedChatPresentation?.decorateSend(send);}

    for(const [field,key,placeholder]of [['query','query','queryPlaceholder'],['chatQuery','chatQuery','chatQueryPlaceholder']]){const scope=field==='query'?left:right;bind(scope,'[data-check-observation-field="'+field+'"]',key,'aria-label');bind(scope,'[data-check-observation-field="'+field+'"]',placeholder,'placeholder');}
    const view=checkObservationView(),counts=checkObservation.counts(state.checkOverview?.sessions||[]);for(const option of left.querySelectorAll('[data-check-observation-field="filter"] option'))workflowBind(option,'checks.observation.categoryCount',{args:{category:i18n.t('checks.observation.category.'+option.value),count:counts[option.value]||0}});
    bind(left,'[data-check-observation-field="filter"]','filter','aria-label');bind(right,'[data-check-observation-field="role"]','participant','aria-label');bind(right,'[data-check-observation-field="chatFilter"]','chatFilter','aria-label');bind(right,'[data-check-observation-field="historyFilter"]','historyFilter','aria-label');bind(chat,'[data-check-central-thread]','centralThread','aria-label');bind(right,'.project-right-tabs','rightTabs','aria-label');
    for(const option of right.querySelectorAll('[data-check-observation-field="role"] option')){if(option.value==='all')workflowBind(option,'checks.observation.allParticipants');else if(Object.hasOwn(checkObservation.roles,option.value))workflowBind(option,'checks.observation.role.'+option.value);}
    for(const option of right.querySelectorAll('[data-check-observation-field="chatFilter"] option'))workflowBind(option,'checks.observation.chat.'+option.value);
    for(const option of right.querySelectorAll('[data-check-observation-field="historyFilter"] option'))workflowBind(option,'checks.observation.filterType.'+option.value);
    for(const option of chat.querySelectorAll('[data-check-central-thread] option')){const item=view.conversations.find(item=>item.threadId===option.value);if(!option.value)workflowBind(option,'checks.observation.assistant');else if(item)option.textContent=(checkObservation.roles[item.role]||item.role||i18n.t('checks.observation.participant'))+' · '+(item.titles||[]).join(' · ');}
    for(const node of right.querySelectorAll('[data-check-conversation-state]'))node.textContent=checkObservation.conversationState(node.dataset.checkConversationState);
    const work=right.querySelector('[data-check-current-work]>small');if(work)work.textContent=checkObservation.currentWork(state.checkSession||{})||'';
    for(const node of right.querySelectorAll('[data-check-branch-progress]')){const branch=state.checkSession?.semanticBranches?.branches?.find(item=>item.branchId===node.dataset.checkBranchProgress);if(branch)node.textContent=checkObservation.semanticProgress(state.checkSession,branch);}
    for(const node of right.querySelectorAll('[data-check-settings]')){workflowBind(node,'checks.settings.title',{attribute:'title'});workflowBind(node,'checks.settings.title',{attribute:'aria-label'});}
  }
  let checkSidebarScope=null;
  function localizeCheckSidebar(){
    const i18n=window.CanvasI18n;if(state.kind!=='project-checks'||!i18n?.getState().applied)return;
    const value=checkInput(),session=state.checkSession,bind=(selector,key,options)=>{for(const node of left.querySelectorAll(selector))i18n.bind(node,key,options);};
    for(const name of ['scopeKind','mode','scopeStrategy','permissionMode','participationMode','title','instruction','comments','exclusions','protectedPaths','attachments']){
      const control=left.querySelector('[data-check-edit="'+name+'"]');if(!control)continue;i18n.bind(control.closest('label')?.querySelector('span'),'checks.field.'+name);
      for(const option of control.options||[])i18n.bind(option,'checks.option.'+name+'.'+option.value);
    }
    for(const name of ['specConsistencyEnabled','finalChecksEnabled','reviewPolicyDefault','passReviewPolicy']){const control=left.querySelector('[data-check-edit="'+name+'"]');if(control)i18n.bind(control.closest('label')?.querySelector('span'),'checks.toggle.'+name,{args:{pass:session?.auditPass?.pass||1}});}
    for(const id of ['scope','process','participation','materials'])bind('[data-check-disclosure="'+id+'"] > summary > span','checks.group.'+id);
    bind('[data-check-disclosure="scope"] > summary > small','checks.directionsCount',{args:{count:new Set(value.checkerIds).size}});bind('[data-check-disclosure="materials"] > summary > small','checks.materialsCount',{args:{count:(value.attachments||[]).length}});bind('[data-check-disclosure="process"] > summary > small','checks.mode.'+(value.mode==='quick'?'quick':value.mode==='semantic'?'semantic':'structured'));
    const scopeHelp=left.querySelector('[data-check-edit="scopeKind"]')?.closest('label')?.nextElementSibling;if(scopeHelp?.matches('small.check-help'))i18n.bind(scopeHelp,'checks.scopeSelection',{args:{capsules:value.capsuleIds.length,groups:value.groupIds.length}});
    const permission=left.querySelector('[data-check-edit="permissionMode"]'),permissionHelp=permission?.closest('label')?.nextElementSibling;if(permission){i18n.bind(permission,'checks.permissionHelp',{attribute:'title'});i18n.bind(permission,'checks.permissionHelp',{attribute:'aria-description'});}if(permissionHelp?.matches('small.check-help'))i18n.bind(permissionHelp,'checks.permissionHelp');
    const participation=left.querySelector('[data-check-disclosure="participation"] > .check-group-body'),lastHelp=participation?.lastElementChild;if(lastHelp?.matches('small.check-help')&&lastHelp!==permissionHelp)i18n.bind(lastHelp,value.mode==='structured'?'checks.policyScopes':'checks.quickReviewHelp');
    bind('[data-check-edit="totalPasses"]','checks.passCount',{attribute:'aria-label'});const pass=left.querySelector('.check-pass-inline > span');if(pass)i18n.bind(pass,'checks.pass.'+(value.scopeStrategy==='semantic-parts'?'perPart':Number(value.totalPasses)===1?'one':Number(value.totalPasses)<5?'few':'many'));
    for(const checker of state.checkOverview?.checkers||[]){const key=labels.checkerKey?.(checker);if(!key)continue;const control=left.querySelector('[data-check-checker="'+CSS.escape(checker.checkerId)+'"]');if(control){i18n.bind(control.closest('label')?.querySelector('span'),key+'.title');i18n.bind(control.closest('label'),key+'.description',{attribute:'title'});}}
    bind('[data-check-settings]','checks.settings.title',{attribute:'aria-label'});bind('[data-check-settings]','checks.settings.title',{attribute:'title'});bind('.check-chat-link','checks.discuss');for(const button of left.querySelectorAll('[data-check-open-chat]:not(.check-chat-link)'))i18n.bind(button,'checks.refineTask');
    for(const button of left.querySelectorAll('[data-check-ui-command]')){const id=button.dataset.checkUiCommand,key=id==='start-project-check'?'checks.controls.start':id==='start-project-fix'?'checks.controls.startFix':id==='pause'?'action.pause':id==='stop'?'checks.controls.stop':id==='resume'?(session?.phase==='attention'?'checks.controls.resumeAfterAccess':'action.resume'):null;if(key)i18n.bind(button,key);}
    const status=left.querySelector('.check-control-buttons > span');if(status){const key=checkPendingActions.has(checkOwner())?'pending':checkPendingMessages.has(checkOwner())?'replying':session?.readOnly?'readonly':session?.pauseRequestedAt||session?.stopRequestedAt?'finishing':null;if(key)i18n.bind(status,'checks.controls.'+key);}
  }
  window.CanvasI18n?.subscribe(()=>{localizeCheckSidebar();localizeCheckPresentation();});
  function renderCheckSidebar(markup){
    const template=document.createElement('template');template.innerHTML=markup;
    const header=template.content.querySelector('.project-mode-head'),gear=header?.querySelector('[data-check-settings]');header?.remove();
    const form=template.content.querySelector('.check-setup-scroll'),footer=template.content.querySelector('.check-control-dock');
    const pages=document.createElement('div'),fresh=document.createElement('div'),list=document.createElement('div');fresh.dataset.sidebarPage='new';list.dataset.sidebarPage='list';fresh.className=list.className='sidebar-page';
    list.innerHTML='<div data-check-list-filters></div>'+renderCheckSessions();
    if(state.checkSession){const details=document.createElement('details');details.className='sidebar-section';details.dataset.checkSelectedSettings='';const summary=document.createElement('summary');summary.textContent='Настройки выбранной проверки';details.append(summary,form);list.append(details);}else fresh.append(form);
    pages.append(fresh,list);if(footer)pages.append(footer);
    const output=document.createElement('div');output.append(...pages.childNodes);window.SidebarPanels.set(left,output.innerHTML);
    window.SidebarPanels.tabs(left,[{key:'new',title:'Новая проверка',localeKey:'nav.newCheck',page:left.querySelector('[data-sidebar-page="new"]')},{key:'list',title:'Проверки',localeKey:'sidebar.checks',page:left.querySelector('[data-sidebar-page="list"]')}],{selected:state.checkSession?'list':'new'});
    const permission=left.querySelector('[data-check-edit="permissionMode"]'),hint=permission?.closest("label")?.nextElementSibling;if(hint?.matches("small.check-help")){permission.title=hint.textContent;permission.setAttribute("aria-description",hint.textContent);hint.hidden=true;}
    const scope=checkOwner();if(checkSidebarScope!==scope){checkSidebarScope=scope;window.SidebarPanels.select(left,state.checkSession?'list':'new');}
    if(gear){gear.classList.add('sidebar-gear');left.querySelector('.canvas-sidebar-tabs').append(gear);}
    localizeCheckSidebar();
  }

  function renderCheckSetup(){
    const session=state.checkSession,value=checkInput(),editable=!session||(!session.readOnly&&["draft","reviewing-check-brief"].includes(session.phase)),disabled=!editable,semanticOwned=Boolean(session?.advisorConversation?.messages?.length),catalog=state.checkOverview?.checkers||[];
    const selected=new Set(value.checkerIds),scope=value.scopeKind==="selection"?value.capsuleIds.length+" капсул · "+value.groupIds.length+" групп":"Весь проект";
    const scopeFields=checkSelect("scopeKind","Область",[["whole-project","Весь проект"],["selection","Выбранные капсулы и группы"]],value.scopeKind,disabled)+(value.scopeKind==="selection"?'<small class="check-help">'+esc(scope)+'. Выбор можно передать с карты.</small>':'');
    const choices='<div class="check-directions">'+catalog.map(item=>'<label class="check-toggle" title="'+esc(item.description||"")+'"><input type="checkbox" data-check-checker="'+esc(item.checkerId)+'"'+(selected.has(item.checkerId)?' checked':'')+(disabled?' disabled':'')+'><span>'+esc(item.title)+'</span></label>').join("")+'</div>';
    const modeField=checkSelect("mode","Режим",[["quick","Быстро"],["structured","Пошагово"]],value.mode,disabled);
    const passField=value.mode==="quick"?'<label class="check-pass-inline"><input aria-label="Количество проходов" type="number" min="1" max="5" data-check-edit="totalPasses" value="'+value.totalPasses+'"'+(disabled?' disabled':'')+'><span>'+(value.scopeStrategy==="semantic-parts"?'на часть':Number(value.totalPasses)===1?'проход':Number(value.totalPasses)<5?'прохода':'проходов')+'</span></label>':'';
    const process='<div class="check-mode-row">'+modeField+passField+'</div>'+checkSelect("scopeStrategy","Охват",[["whole","Целиком"],["semantic-parts","По смысловым частям"]],value.scopeStrategy,disabled)+(value.mode==="structured"?checkToggle("specConsistencyEnabled","Согласовать SPEC шагов",value.specConsistencyEnabled===true,disabled)+checkToggle("finalChecksEnabled","Финальная перепроверка",value.finalChecksEnabled!==false,disabled):'');

    const permission=checkSelect("permissionMode","Разрешения",[["review-required","С подтверждениями"],["automatic-safe","Автоматически, безопасно"],["project-full","Без остановок в проекте"]],value.permissionMode||"review-required",disabled)+'<small class="check-help">«Без остановок» разрешает изменения и удаление файлов только внутри выбранного проекта. Сеть, внешние адреса и действия вне проекта остаются отдельными разрешениями. Архитектурные, продуктовые и визуальные решения по-прежнему определяет режим «Решения».</small>';
    const participation=checkSelect("participationMode","Решения",[["collaborative","Совместно"],["automatic","Автоматически"],["user-led","Пользователь решает"]],value.participationMode,disabled)+permission+(value.mode==="structured"?checkToggle("reviewPolicyDefault","Согласовывать находки перед исправлением",value.reviewPolicyDefault==="required",Boolean(session?.readOnly))+(session?.auditPass?checkToggle("passReviewPolicy","Согласовать текущий проход "+(session.auditPass.pass||1),session.auditPass.reviewPolicy==="required",Boolean(session.readOnly)||!["draft","reviewing-check-brief","reviewing-findings"].includes(session.phase)):'')+(editable?'':'<small class="check-help">Верхняя настройка — для будущих проходов; нижняя — только для текущего.</small>'):'<small class="check-help">Для согласования до исправлений выберите пошаговый режим.</small>');
    const textField=(name,title,content,locked=false)=>'<label class="check-field check-text-field"><span>'+title+'</span><textarea rows="2" data-check-edit="'+name+'"'+(disabled||locked?' disabled':'')+'>'+esc(content||"")+'</textarea></label>';
    const materials='<label class="check-field"><span>Название</span><input data-check-edit="title" value="'+esc(value.title||"")+'"'+(disabled?' disabled':'')+'></label>'+textField("instruction","Задание",value.instruction,semanticOwned)+textField("comments","Дополнительные условия",value.comments,semanticOwned)+textField("exclusions","Исключения · путь на строку",(value.exclusions||[]).join("\n"),semanticOwned)+textField("protectedPaths","Не изменять · путь на строку",(value.protectedPaths||[]).join("\n"))+textField("attachments","Материалы · путь на строку",(value.attachments||[]).join("\n"),semanticOwned)+(semanticOwned?'<button type="button" data-check-open-chat>Уточнить задание с Ассистентом</button>':'');
    renderCheckSidebar('<header class="project-mode-head"><strong>'+(editable?'Настройка проверки':'Параметры проверки')+'</strong><button type="button" data-check-settings aria-label="Настройки проверки">⚙</button></header><div class="check-setup-scroll">'+checkGroup("scope","Что проверять",scopeFields+choices,true,selected.size+" направл.")+checkGroup("process","Как проверять",process,true,modeLabel(value.mode))+checkGroup("participation","Участие",participation)+checkGroup("materials","Задание и материалы",materials,false,(value.attachments||[]).length+" файлов")+'<input type="file" data-project-checker-file accept=".txt,.md,.json" hidden></div><footer class="check-control-dock"><div class="check-control-status">'+esc(session?phaseLabel(session.phase):"")+'</div><div class="check-control-buttons">'+checkControls(session)+'</div><button type="button" class="check-chat-link" data-check-open-chat>Обсудить с Ассистентом</button><div class="check-ui-error" role="alert"></div></footer>');
  }
  function renderCheckSessions(){
    const sessions=state.checkOverview?.sessions||[];
    const cards=sessions.map(item=>{
      const controls=["paused","stopped"].includes(item.phase)?[["resume","Продолжить"]]:["complete","attention"].includes(item.phase)?[]:[["pause","Пауза"],["stop","Стоп"]];
      return `<div data-check-session-card="${esc(item.sessionId)}"><button type="button" data-project-check-session="${esc(item.sessionId)}" class="check-session${item.sessionId===state.checkSession?.sessionId?" active":""}"><strong>${esc(item.title)}</strong><span>${checkPhaseMarkup(item.phase)}${item.result==="attention"?checkViewSpan("attentionSuffix"):""}</span>${item.currentWork?`<small>${esc(checkObservation?.currentWork(item)||"")}</small>`:""}<small data-check-session-time="${esc(item.updatedAt||item.createdAt)}">${esc(new Date(item.updatedAt||item.createdAt).toLocaleString("ru-RU",{day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"}))}</small></button>${controls.length?`<div class="check-session-controls">${controls.map(([type,title])=>`<button type="button" data-check-session-control="${type}" data-session-id="${esc(item.sessionId)}">${title}</button>`).join("")}</div>`:""}</div>`;
    }).join("");
    return checkGroup("sessions","Проверки проекта",(state.checkSession?'<button type="button" class="check-prepare-other" data-check-prepare>Подготовить другую проверку</button>':'')+'<div class="check-sessions">'+cards+'</div>'+(sessions.length?'':'<small class="check-help">Запуски появятся здесь после начала работы.</small>'),true,String(sessions.length));
  }
  async function prepareOtherCheck(scope){
    const owner=viewOwner;if(state.kind!=="project-checks")return;
    await checkDraftSaveFor(state.checkOverview?.projectRoot);
    if(viewOwner!==owner||state.kind!=="project-checks")return;
    rememberCheckLayout();state.checkSession=null;state.selectedFindingId=null;state.checkPreparation=null;
    checkInput();if(scope)Object.assign(state.checkPreparation,scope);
    saveCheckPreparation();persist();renderChecks();
  }
  async function ensureCheckSession(operation=checkOperation()){
    await operation.draftSave;
    if(operation.session)return operation.session;
    const key=operation.preparation;
    if(!checkCreations.has(key)){
      const creating=checksApi.create(operation.input,operation.binding).then(session=>{
        if(checkOperationVisible(operation)&&state.checkPreparation===operation.preparation&&!state.checkSession){state.checkSession=session;persist();renderChecks();}
        return session;
      }).finally(()=>{if(checkCreations.get(key)===creating)checkCreations.delete(key);});
      checkCreations.set(key,creating);
    }
    return checkCreations.get(key);
  }
  function queueCheckPatch(patch){
    const operation=checkOperation(),id=operation.session?.sessionId,root=operation.root;
    if(!id){Object.assign(checkInput(),patch);saveCheckPreparation();renderChecks();return Promise.resolve();}
    const save=operation.draftSave.catch(()=>{}).then(async()=>{
      const current=await checksApi.session(id,operation.binding),result=await checksApi.command({type:"update-check-draft",sessionId:id,expectedRevision:current.revision,commandId:crypto.randomUUID(),patch},operation.binding);
      if(checkOperationVisible(operation)&&state.checkSession?.sessionId===id){state.checkSession=result;renderChecks();}
    });
    return trackCheckDraftSave(root,save);
  }
  let unbindCheckError=()=>{};
  function showCheckError(error){
    const target=left.querySelector(".check-ui-error");
    if(!target)return;
    unbindCheckError();
    unbindCheckError=()=>{};
    const review=window.ProjectCheckReviewError?.parse(error);
    target.textContent=review?.text||error?.message||String(error);
    if(review){
      target.title=review.diagnostic;
      unbindCheckError=window.CanvasI18n?.bind(target,review.key)||unbindCheckError;
    }else if(error?.[workspaceErrorCaption]){
      target.title=error.message;
      unbindCheckError=window.CanvasI18n?.bind(target,error[workspaceErrorCaption])||unbindCheckError;
    }else target.removeAttribute("title");
  }
  async function performCheckControl(type){
    const operation=checkOperation(),owner=checkOwner(),root=operation.root,id=operation.session?.sessionId;
    if(checkPendingActions.has(owner)||checkPendingMessages.has(owner))return;
    checkPendingActions.add(owner);renderChecks();let createdId;
    try{
      const target=type==="start-project-check"?await ensureCheckSession(operation):{sessionId:id};createdId=target.sessionId;
      checkPendingActions.add(root+":"+createdId);
      await executeCheckCommand(createdId,type,{},operation);
    }catch(error){if(checkOperationVisible(operation))state.checkUiError=error?.message||String(error);}
    finally{
      checkPendingActions.delete(owner);if(createdId)checkPendingActions.delete(root+":"+createdId);
      if(checkOperationVisible(operation)){renderChecks();if(state.checkUiError){showCheckError(state.checkUiError);state.checkUiError=null;}}
    }
  }
  async function loadChecks(route={}){
    if(!checksApi)throw workspaceError("workflow.view.error.checkBackendUnavailable","Контур проверки проекта недоступен.");
    if(state.kind!=="project-checks")return;
    if(shellLoad){shellLoad.retired=true;for(const part of shellLoad.parts?.values()||[]){clearTimeout(part.timer);part.cancel?.();}}
    const entry={kind:state.kind,route:{...route},owner:viewOwner,binding:{...(window.desktopAPI?.workspace?.binding?.()||{})},reading:false,retired:false};shellLoad=entry;
    return loadChecksView(entry);
  }
  async function loadChecksView(entry){
    if(!shellIsVisible(entry)||entry.reading)return;
    entry.reading=true;entry.parts=new Map();state.checksLoading=true;checksDirty=false;
    const request=++state.checksLoad,remembered={...readRoute("project-checks"),...entry.route};
    entry.onSettled=()=>{if(shellIsVisible(entry)&&!entry.reading&&checksDirty&&[...entry.parts.values()].every(part=>!part.pending&&part.status==="ready"))scheduleChecksRefresh();};
    const overview=await readWorkflowPart(entry,"primary",()=>checksApi.overview(),value=>{if(state.checkOverview?.projectRoot!==value.projectRoot)state.checkPreparation=null;state.checkOverview=value;});
    if(!overview||!shellIsVisible(entry)){
      const primary=entry.parts.get("primary");
      entry.reading=Boolean(primary?.pending);
      if(primary)primary.retry=()=>primary.pending?primary.promise:loadChecksView(entry);
      if(shellIsVisible(entry)){
        state.checksLoading=false;
        renderShell(entry,primary?.error||null);
      }
      return;
    }
    const id=remembered.sessionId===null?null:remembered.sessionId&&overview.sessions.some(item=>item.sessionId===remembered.sessionId)?remembered.sessionId:overview.sessions[0]?.sessionId||null;
    entry.selectedSessionId=id;
    await readWorkflowPart(entry,"session",async()=>({session:id?await checksApi.session(id):null}),value=>applyPrepared({kind:"project-checks",overview,session:value.session,remembered},entry.route));
    if(shellIsVisible(entry)&&request===state.checksLoad){
      entry.reading=false;state.checksLoading=false;
      if(entry.route.createDraft){state.pendingCheckScope={scopeKind:entry.route.scopeKind==="selection"?"selection":"whole-project",capsuleIds:entry.route.capsuleIds||[],groupIds:entry.route.groupIds||[]};entry.route.createDraft=false;openCheckDialog();}
      entry.onSettled();
    }
  }
  function applyCheckLoadIndicators(){
    const entry=shellLoad;if(entry?.kind!=="project-checks"||!entry.parts||!shellIsVisible(entry))return;
    for(const [name,title]of [["primary","Список проверок"],["session","Выбранная проверка"]]){const markup=workflowPartMarkup(entry,name,title);if(markup)(right.querySelector(".project-mode-right-scroll")||right).insertAdjacentHTML("afterbegin",markup);}
    const session=entry.parts.get("session");if(session&&session.status!=="ready"&&entry.selectedSessionId){
      for(const control of left.querySelectorAll("button,input,select,textarea"))control.disabled=true;
      window.SharedChatView?.loading(chat,{kind:"project-checks",message:"Загрузка выбранной проверки…",messageKey:"workflow.view.load.checkSessionChat"});
    }
    localizeLoadIndicators();
  }
  function analysisDecisionMarkup(session){
    const groups=session.fixAnalysis?.groups||[],decisions=new Map((session.decisions||[]).map(item=>[item.groupId,item]));
    const cards=groups.map(group=>{const analysis=group.analysis||{},decision=decisions.get(group.groupId),questions=(session.fixAnalysis?.questions||[]).filter(item=>item.groupId===group.groupId&&item.state!=="answered");if(decision)return `<div class="project-check-decision resolved" data-analysis-group="${esc(group.groupId)}"><strong>${esc(group.key)}</strong><p>${esc(analysis.summary||analysis.rootCause||"")}</p><small><span data-check-review="${decision.automatic?"coordinatorDecision":"userDecision"}">${decision.automatic?"Решение координатора":"Ваше решение"}</span>: ${esc(decision.text||decision.option?.title||decision.optionId||"")}</small></div>`;return `<div class="project-check-decision" data-analysis-group="${esc(group.groupId)}"><strong>${esc(group.key)}</strong><p>${esc(analysis.summary||analysis.rootCause||"")}</p>${questions.map(item=>`<p><strong><span data-check-review="groupDecisionNeeded">Нужно решение:</span></strong> ${esc(item.text)}${item.rationale?` <small>${esc(item.rationale)}</small>`:""}</p>`).join("")}${(analysis.options||[]).map(option=>`<label><input type="radio" name="decision-${esc(group.groupId)}" value="${esc(option.optionId)}"${option.recommended?" checked":""}> <span>${esc(option.title)}</span></label>`).join("")}<textarea data-decision-text="${esc(group.groupId)}" data-check-decision-question="${questions.length>0}" placeholder="${questions.length?"Ответы на существенные вопросы":"Выберите вариант или напишите своё решение. Комментарий необязателен"}"></textarea><button type="button" data-record-decision="${esc(group.groupId)}"><span data-check-review="saveDecision">Сохранить решение</span></button></div>`;}).join("");
    const ready=groups.every(group=>decisions.has(group.groupId));
    return `<article class="project-mode-card project-check-action-card"><h3><span data-check-review="causesAndDecisions">Причины и решения</span></h3>${cards}<button type="button" class="primary" data-project-check-action="finish-analysis"${ready?"":" disabled"}>${ready?"Сформировать план":"Сначала ответьте на существенные вопросы"}</button></article>`;
  }
  function groupingNoticeMarkup(session){
    const issues=session.fixAnalysis?.grouping?.validationIssues||[];
    if(!issues.length)return "";
    const titles={
      UNKNOWN_FINDING:["groupUnknown","Неизвестная ссылка"],
      AMBIGUOUS_FINDING:["groupAmbiguous","Ссылка в нескольких группах"],
      MISSING_FINDING_REFERENCES:["groupMissing","Группа без списка находок"]
    };
    const captions=issues.map(item=>{
      const [key,title]=Object.hasOwn(titles,item.code)?titles[item.code]:["groupUnspecified","Неуточнённая ссылка"];
      const id=item.findingId?": "+esc(item.findingId):"";
      return '<span data-check-review="'+key+'">'+esc(title)+'</span>'+id;
    });
    return '<p class="check-help project-settings-warning" role="status"><span data-check-review="groupNotice">Все находки сохранены. Неотнесённые и неоднозначные оставлены отдельно.</span><br>'+captions.join(" · ")+'</p>';
  }
  function checkReviewMarkup(session){
    if(!session)return "";
    if(session.phase==="attention"&&session.result?.reason==="canvas-scope-changed"){
      const delta=session.canvasScopeDelta||{},line=(title,values,key)=>values?.length?`<span><span data-check-review="${key}">${esc(title)}</span></span><b>${esc(values.join(", "))}</b>`:"";
      return `<article class="project-mode-card project-check-action-card"><h3><span data-check-review="scopeChanged">Выбранная область изменилась</span></h3><p><span data-check-review="scopeChangedHint">Капсулы или группы изменились после создания проверки. Устаревший охват не запускался.</span></p><div class="project-mode-facts">${line("Добавлены капсулы",delta.addedCapsuleIds,"delta.addedCapsules")}${line("Удалены капсулы",delta.removedCapsuleIds,"delta.removedCapsules")}${line("Изменены капсулы",delta.changedCapsuleIds,"delta.changedCapsules")}${line("Добавлены группы",delta.addedGroupIds,"delta.addedGroups")}${line("Удалены группы",delta.removedGroupIds,"delta.removedGroups")}${line("Изменены группы",delta.changedGroupIds,"delta.changedGroups")}</div><button type="button" class="primary" data-project-check-action="accept-canvas-scope-delta"><span data-check-review="acceptSelection">Принять актуальный выбор и продолжить</span></button></article>`;
    }
    if(session.phase==="reviewing-scope"){
      const paths=session.scope?.kind==="selection"?session.implementationMap?.proposedPaths||[]:(session.inventory?.entries||[]).filter(item=>item.kind==="file"&&item.coverage==="included").map(item=>item.path);
      return `<article class="project-mode-card project-check-action-card"><h3><span data-check-review="confirmScope">Подтвердите охват</span></h3><p><span data-check-review="scopeHint">Проверяются только отмеченные пути. Неподдерживаемые и нечитаемые области остаются видимыми пробелами.</span></p><div class="project-check-options">${paths.map(path=>`<label><input type="checkbox" data-scope-path="${esc(path)}" checked> <span>${esc(path)}</span></label>`).join("")}</div><button type="button" class="primary" data-project-check-action="review-scope"><span data-check-review="confirmScopeAction">Подтвердить охват</span></button></article>`;
    }
    if(session.phase==="reviewing-plan")return `<article class="project-mode-card project-check-action-card"><h3><span data-check-review="checkPlan">План проверки</span></h3><p><span data-check-review="checkPlanHint">Уточните условия и параметры проверки. Недоступный метод останется отмечен; его можно исключить.</span></p><div class="project-check-criteria">${(session.criteriaPlan?.criteria||[]).map(item=>`<div data-check-criterion="${esc(item.checkerId)}::${esc(item.criterionId)}"><label><input type="checkbox" data-criterion-include${item.state!=="excluded"?" checked":""}> <strong>${esc(item.title||item.criterionId)}</strong></label><small>${esc(item.checkerId)} · ${esc(item.method)} · ${esc(item.state)}${item.blockedReason?` · ${esc(item.blockedReason)}`:""}</small><label><span data-check-review="passCondition">Условие прохождения</span><textarea data-criterion-pass-condition>${esc(item.passCondition||"")}</textarea></label>${item.specification?window.ProjectCheckMethodFields.markup(item.specification):""}</div>`).join("")}</div><button type="button" class="primary" data-project-check-action="review-plan"><span data-check-review="confirmShownPlan">Подтвердить показанный план</span></button></article>`;
    if(session.phase==="waiting-permission"){
      const quick=Boolean(session.pendingQuickMutations),methods=session.dynamicPlan?.methods||[];
      return `<article class="project-mode-card project-check-action-card"><h3><span data-check-review="permission">Требуется разрешение</span></h3><p>${quick?'<span data-check-review="quickWriteHint">Локальные правки будут записаны через журнал быстрого прохода.</span>':`<span data-check-review="methodsLabel">Исполняемые методы:</span> ${methods.length?esc(methods.map(item=>item.method).join(", ")):'<span data-check-review="notSpecified">не указаны</span>'}`}</p>${quick?`${(session.pendingQuickMutations.mutations||[]).map(item=>`<details><summary><span data-check-review="${item.delete===true?"operation.delete":item.expectedHash==null?"operation.create":"operation.modify"}">${esc(item.delete===true?"Удалить":item.expectedHash==null?"Создать":"Изменить")}</span> · ${esc(item.path)}</summary>${item.delete===true?"<p><span data-check-review=\"fileDeleted\">Файл будет удалён.</span></p>":`<p><span data-check-review="preparedContent">Подготовленное содержимое файла:</span></p><pre>${esc(item.content||"")}</pre>`}</details>`).join("")}`:methods.map(item=>`<details><summary>${esc(item.checkerId)} · ${esc(item.criterionId)} · ${esc(item.method)}</summary><pre>${esc(JSON.stringify(item,null,2))}</pre></details>`).join("")}<button type="button" class="primary" data-project-check-action="${quick?"grant-quick":"grant-dynamic"}"><span data-check-review="allowShown">Разрешить только показанный объём</span></button></article>`;
    }
    if(session.phase==="reviewing-audit"){
      const active=(session.findings||[]).filter(item=>item.state==="active");
      return active.length
        ? "<article class=\"project-mode-card project-check-action-card\"><h3><span data-check-review=\"findingsReady\">Находки готовы к разбору</span></h3><p><span data-check-review=\"readonlyUntilPlan\">Код остаётся только для чтения до подтверждённого плана исправлений.</span></p><button type=\"button\" class=\"primary\" data-project-check-action=\"begin-analysis\"><span data-check-review=\"beginAnalysis\">Начать анализ исправлений</span></button></article>"
        : "<article class=\"project-mode-card project-check-action-card\"><h3><span data-check-review=\"noFindings\">Активных находок нет</span></h3><p><span data-check-review=\"noFindingsHint\">Исправление не запускается. Непроверенные, исключённые и неподдерживаемые области остаются видимыми пробелами охвата и не считаются успешной проверкой.</span></p></article>";
    }
    if(session.phase==="reviewing-findings"){
      const review=session.findingReview,groups=review?.groups||[],findingsById=new Map((session.findings||[]).map(item=>[item.findingId,item]));
      return `<article class="project-mode-card project-check-action-card"><h3><span data-check-review="agreeFindings">Согласуйте найденное</span></h3><p><span data-check-review="agreeFindingsHint">Проверка уже завершена. До исправлений можно обсудить группы с Ассистентом или задать решение вручную.</span></p>${groupingNoticeMarkup(session)}${groups.map(group=>`<div class="project-check-decision" data-finding-review-group="${esc(group.groupId)}"><label><input type="checkbox" data-review-group-select value="${esc(group.groupId)}"> <strong>${esc(group.key)}</strong></label><small>${esc(group.findingIds.length)} находок</small>${group.findingIds.map(id=>`<label><input type="checkbox" data-review-finding-select value="${esc(id)}"> <span>${esc(findingsById.get(id)?.claim||id)}</span></label>`).join("")}<label><span data-check-review="decision">Решение</span><select data-group-disposition>${options(["fix","false-positive","deferred","excluded","accepted-risk","needs-decision"],group.disposition)}</select></label><label><span data-check-review="reason">Причина</span><input data-group-reason value="${esc(group.reason||"")}" placeholder="Обязательна для отклонения или риска"></label><div class="project-card-actions"><button type="button" data-split-finding-group="${esc(group.groupId)}"${group.findingIds.length<2?" disabled":""}><span data-check-review="split">Отделить выбранные</span></button><button type="button" data-save-finding-group="${esc(group.groupId)}"><span data-check-review="saveDecision">Сохранить решение</span></button></div></div>`).join("")}<div class="project-card-actions"><button type="button" data-merge-finding-groups><span data-check-review="merge">Объединить отмеченные группы</span></button></div></article>`;
    }
    if(session.phase==="grouping-fixes")return `<article class="project-mode-card project-check-action-card"><h3><span data-check-review="analyzing">Анализируем причины</span></h3><p><span data-check-review="analyzingHint">Проверка продолжает работу в фоне. Существенные вопросы появятся здесь только если ответ действительно изменит план.</span></p></article>`;
    if(session.phase==="deep-fix-analysis"&&session.pendingRun?.kind==="global-fix-plan")return `<article class="project-mode-card project-check-action-card"><h3><span data-check-review="planning">Формируем общий план</span></h3><p><span data-check-review="planningHint">Координатор объединяет принятые решения, зависимости, границы записи и проверки. Работа идёт в фоне.</span></p></article>`;
    if(session.phase==="deep-fix-analysis")return analysisDecisionMarkup(session);
    const specificationNotes=[...new Set([session.result?.message,...Object.values(session.fixSpecificationSet?.units||{}).map(unit=>unit.notes)].filter(Boolean))].join("\n");
    if(session.phase==="reviewing-fix-plan"||session.phase==="attention"&&session.result?.reason==="fix-specification-blocked"&&session.fixSpecificationSet?.state==="attention"&&!session.pendingRun&&!session.campaign&&!session.baseline)return `<article class="project-mode-card project-check-action-card"><h3><span data-check-review="fixPlan">План исправлений</span></h3>${session.phase==="attention"?`<p>${esc(specificationNotes||session.fixSpecificationSet?.blockedReason||"Уточните пути и задание по замечаниям спецификации.")}</p>`:""}<p><span data-check-review="fixPlanHint">Проверьте порядок шагов и файлы, которые они могут менять.</span></p>${(session.implementationPlan?.steps||[]).map((step,index)=>`<div class="project-check-step" data-fix-step="${esc(step.stepId)}"><label><input type="checkbox" data-step-include checked> <span data-check-review="include">Включить</span></label><label><span data-check-review="order">Порядок</span><input type="number" min="1" data-step-order value="${index+1}"></label><label><span data-check-review="name">Название</span><input data-step-title value="${esc(step.title)}"></label><label><span data-check-review="explanation">Пояснение</span><textarea data-step-description>${esc(step.description||"")}</textarea></label><label><span data-check-review="writePaths">Пути записи</span><textarea data-step-write-set>${esc((step.writeSet||[]).join("\n"))}</textarea></label><small>${esc(step.checks?.length||0)} проверок</small></div>`).join("")}<div class="project-check-actions"><button type="button" data-project-check-action="return-analysis"><span data-check-review="returnAnalysis">Вернуть в анализ</span></button><button type="button" class="primary" data-project-check-action="review-edited-fix-plan"><span data-check-review="confirmPlan">Подтвердить план</span></button></div></article>`;
    if(session.phase==="preparing-fix-specifications"){
      const set=session.fixSpecificationSet||{},done=Object.values(set.units||{}).filter(item=>item.acceptedRef?.hash).length,total=(set.order||[]).length,current=set.order?.[set.cursor]||"набор";
      return `<article class="project-mode-card project-check-action-card"><h3><span data-check-review="preparingSpecs">Готовим спецификации</span></h3><p><span data-check-review="specsHint">Код ещё не изменяется. Для каждого принятого шага автор составляет точное задание, а контролёр проверяет его выполнимость.</span>${set.consistencyEnabled?" После этого весь набор будет проверен на пересечения.":""}</p><div class="project-mode-facts"><span><span data-check-review="complete">Готово</span></span><b>${esc(done)}/${esc(total)}</b><span><span data-check-review="currentAction">Текущее действие</span></span><b>${esc(set.purpose||"—")}</b><span><span data-check-review="step">Шаг</span></span><b>${esc(current)}</b></div>${(set.order||[]).map(stepId=>`<div class="project-check-step"><strong>${esc((session.implementationPlan?.steps||[]).find(item=>item.stepId===stepId)?.title||stepId)}</strong><small>${esc(set.units?.[stepId]?.state||"pending")}</small></div>`).join("")}</article>`;
    }
    if(session.phase==="preparing-campaign"){const preflight=session.baselinePreflight,ready=preflight?.state==="ready";return `<article class="project-mode-card project-check-action-card"><h3><span data-check-review="beforeWrite">Перед первой записью</span></h3><p><span data-check-review="baselineHint">Baseline охватит всё живое дерево проекта, независимо от охвата аудита.</span></p>${preflight?`<div class="project-mode-facts"><span><span data-check-review="state">Состояние</span></span><b>${ready?'<span data-check-review="baselineReady">Проверено</span>':'<span data-check-review="baselineStale">Нужно обновить</span>'}</b><span><span data-check-review="objects">Объекты</span></span><b>${esc(preflight.objectCount||0)}</b><span><span data-check-review="files">Файлы</span></span><b>${esc(preflight.fileCount||0)}</b><span><span data-check-review="uniqueData">Уникальные данные</span></span><b data-check-byte-value="${esc(preflight.estimatedBytes||0)}">${esc(bytes(preflight.estimatedBytes))}</b><span><span data-check-review="requiredSpace">Потребуется с резервом</span></span><b data-check-byte-value="${esc(preflight.storage?.required||0)}">${esc(bytes(preflight.storage?.required))}</b><span><span data-check-review="freeSpace">Свободно</span></span><b data-check-byte-value="${esc(preflight.storage?.freeBytes||0)}">${esc(bytes(preflight.storage?.freeBytes))}</b><span>Git</span><b>${esc(preflight.git?.state||"недоступен")}</b></div>`:"<p><span data-check-review=\"baselinePreflight\">Сначала будет выполнен read-only расчёт объёма и доступного места.</span></p>"}<button type="button" class="${ready?"primary":""}" data-project-check-action="${ready?"start-campaign":"prepare-campaign"}">${ready?"Создать baseline и начать":"Рассчитать baseline заново"}</button></article>`;}
    if(session.phase==="fixing")return `<article class="project-mode-card project-check-action-card"><h3><span data-check-review="automaticSteps">Автоматические шаги исправления</span></h3><p><span data-check-review="automaticHint">Координатор выполняет готовый шаг, проверяет его одним итогом и сам открывает следующий. Ввод служебных полей не требуется.</span></p>${(session.implementationPlan?.steps||[]).map(step=>`<div class="project-check-step"><strong>${esc(step.title)}</strong><small>${esc(step.state)}</small></div>`).join("")}</article>`;
    if(session.phase==="integration-verify"){const needsGrant=session.recheckNeedsDynamicGrant===true,methods=session.dynamicPlan?.methods||[];return `<article class="project-mode-card project-check-action-card"><h3><span data-check-review="fixesDone">Исправления выполнены</span></h3>${checkStepGapMarkup(session)}${needsGrant?`<p><span data-check-review="regrantHint">Код изменился, поэтому прежнее разрешение больше не действует. Перед полной перепроверкой подтвердите заново только показанные исполняемые методы.</span></p>${methods.map(item=>`<details><summary>${esc(item.checkerId)} · ${esc(item.criterionId)} · ${esc(item.method)}</summary><pre>${esc(JSON.stringify(item,null,2))}</pre></details>`).join("")}<button type="button" class="primary" data-project-check-action="grant-dynamic"><span data-check-review="grantFinal">Разрешить методы финальной перепроверки</span></button>`:"<button type=\"button\" class=\"primary\" data-project-check-action=\"final-recheck\"><span data-check-review=\"recheckAll\">Перепроверить весь охват</span></button>"}</article>`;}
    if(session.phase==="paused"&&session.result?.status==="blocked"){const conflicts=session.result.conflicts||[];return `<article class="project-mode-card project-check-action-card"><h3>${conflicts.length?"Обнаружено внешнее изменение":"Проверка шага остановилась на безопасной границе"}</h3><p>${conflicts.length?"Чужая версия сохранена: проверка ничего поверх неё не записала. Верните конфликтующий файл к ожидаемой версии либо восстановите baseline после просмотра списка.":esc(session.result.reason||"Требуется устранить блокировку и продолжить.")}</p>${conflicts.map(item=>`<small>${esc(item.path||"неизвестный путь")} · ${esc(item.code)} · шаг ${esc(item.stepId)}</small>`).join("")}<small>Шаги: ${esc((session.result.stepIds||[session.result.stepId]).filter(Boolean).join(", ")||"—")}. После «Продолжить» координатор повторит только незавершённые ветви и их проверки.</small></article>`;}
    if(session.phase==="recovery-required"&&session.result?.reason==="unknown-outcome")return `<article class="project-mode-card project-check-action-card"><h3><span data-check-review="unknownInterrupted">Результат прерванного действия неизвестен</span></h3><p><span data-check-review="unknownInterruptedHint">Система не повторила действие автоматически. Сначала проверьте состояние проекта; явный повтор снова пройдёт проверки хешей и разрешений.</span></p><div class="project-check-actions"><button type="button" data-project-check-action="keep-recovery">Оставить для разбора</button><button type="button" class="primary" data-project-check-action="retry-recovery">Явно повторить</button></div></article>`;
    if(session.phase==="recovery-required"&&session.pendingRestore)return `<article class="project-mode-card project-check-action-card"><h3><span data-check-review="recoveryAttention">Восстановление требует внимания</span></h3><p><span data-check-review="recoveryAttentionHint">Система сверила дерево и не стала автоматически повторять запись. Кнопка восстановления ниже заново покажет и применит только явное действие.</span></p></article>`;
    if(session.phase==="recovery-required"&&session.pendingCancellation)return `<article class="project-mode-card project-check-action-card"><h3><span data-check-review="cancelAttention">Отмена требует внимания</span></h3><p><span data-check-review="cancelAttentionHint">Система не удаляет сессию, пока возврат файлов не подтверждён. Повторная явная отмена продолжит с актуальной сверки.</span></p></article>`;
    if(session.phase==="attention"&&session.quickSeries?.stopReason==="scope-delta-required"){const candidates=new Set((session.quickScopeDelta?.candidates||[]).map(item=>item.path)),requested=session.quickScopeDelta?.requestedPaths||[],available=requested.filter(path=>candidates.has(path)),unavailable=new Set(session.result?.unavailablePaths||[]),mismatch=new Set(session.result?.hashMismatchPaths||[]);return `<article class="project-mode-card project-check-action-card"><h3><span data-check-review="expandScope">Расширение охвата</span></h3><p><span data-check-review="expandScopeHint">Проход запросил дополнительные пути. Они не добавятся без явного подтверждения; недоступные и изменившиеся файлы подтвердить нельзя.</span></p><div class="project-check-options">${requested.map(path=>candidates.has(path)?`<label><input type="checkbox" data-quick-delta-path="${esc(path)}" checked> <span>${esc(path)}</span></label>`:`<label class="disabled"><input type="checkbox" disabled> <span>${esc(path)} · ${mismatch.has(path)?"хеш уже изменился":unavailable.has(path)?"путь недоступен":"нельзя подтвердить"}</span></label>`).join("")}</div><button type="button" class="primary" data-project-check-action="approve-scope-delta"${available.length?"":" disabled"}><span data-check-review="confirmPaths">Подтвердить выбранные пути</span></button></article>`;}
    if(session.phase==="attention"&&session.quickSeries?.stopReason==="high-risk-requires-structured")return `<article class="project-mode-card project-check-action-card"><h3><span data-check-review="structuredNeeded">Нужна пошаговая кампания</span></h3><p><span data-check-review="structuredNeededHint">Быстрый проход остановлен до записи: обнаружен внешний или высокорисковый эффект. Для него требуются общий план, baseline и отдельное разрешение.</span></p><pre>${esc(JSON.stringify(session.result?.effects||[],null,2))}</pre></article>`;
    if(session.phase==="attention"&&session.fixSpecificationSet&&session.fixSpecificationSet.state!=="ready")return `<article class="project-mode-card project-check-action-card"><h3><span data-check-review="specAttention">Спецификация требует внимания</span></h3><p>${esc(session.result?.message||session.error?.message||"Подготовка остановилась на безопасной границе. Проект не изменён.")}</p><button type="button" class="primary" data-project-check-action="retry-fix-specifications"><span data-check-review="retryPreparation">Повторить подготовку</span></button></article>`;
    if(session.phase==="attention"&&session.quickSeries?.stopReason==="needs-decision")return "<article class=\"project-mode-card project-check-action-card\"><h3><span data-check-review=\"decisionNeeded\">Требуется решение</span></h3><p><span data-check-review=\"keepContextHint\">Оставшиеся быстрые проходы остановлены; существующий контекст будет сохранён.</span></p><button type=\"button\" class=\"primary\" data-project-check-action=\"transition-structured\">Перейти к структурированному исправлению</button></article>";
    if(session.report)return `<article class="project-mode-card project-check-action-card"><h3><span data-check-review="result">Итог проверки</span></h3>${checkStepGapMarkup(session)}<p>${labels.hasDefaultCheckDisclaimer(session.report)?`<span data-check-report-disclaimer>${esc(session.report.disclaimer)}</span>`:esc(session.report.disclaimer||"")}</p><button type="button" data-project-check-action="pin-report">${session.report.pinned?"Открепить доказательства":"Закрепить доказательства"}</button></article>`;
    return "";
  }
  function checkStepGapMarkup(session){
    const gaps=session.report?.stepCheckGaps||(session.implementationPlan?.steps||[]).filter(step=>step.state==="unverified").map(step=>({stepId:step.stepId,title:step.title,checks:(step.checkLoop?.checks||[]).filter(check=>check.state==="unverified")}));
    if(!gaps.length)return "";
    return `<details class="project-check-step-gaps" open><summary><span data-check-review="stepGapCount" data-check-review-args="${esc(JSON.stringify({count:gaps.length}))}">Исправления выполнены · не подтверждено: ${esc(gaps.length)}</span></summary>${gaps.map(step=>`<div class="project-check-step"><strong>${esc(step.title||step.stepId)}</strong>${step.checks?.length?step.checks.map(check=>`<p>${esc(check.criterion||check.checkId)} · <span data-check-review="stepGapUnverified">не проверено</span>${check.notes?`<br>${esc(check.notes)}`:""}</p>`).join(""):"<p><span data-check-review=\"noLocalCheck\">Локальная проверка не задана.</span></p>"}${["attention","complete"].includes(session.phase)&&!session.pendingRun&&session.implementationPlan?.steps?.some(item=>item.stepId===step.stepId&&item.state==="unverified"&&item.checkLoop?.execution?.completed)?`<button type="button" data-project-check-action="retry-step-checks" data-step-id="${esc(step.stepId)}"><span data-check-review="retryUnconfirmed">Повторить неподтверждённые проверки</span></button>`:""}</div>`).join("")}</details>`;
  }
  function checkRecoveryMarkup(session){
    if(!session)return "";const actions=[];
    if(session.quickPassJournal?.state==="committed"&&session.quickPassJournal?.rollback?.state!=="rolled-back")actions.push("<button type=\"button\" data-project-check-action=\"rollback-quick\"><span data-check-review=\"rollbackQuick\">Откатить быстрый проход</span></button>");
    if(session.baseline?.state==="verified")actions.push("<button type=\"button\" data-project-check-action=\"restore-baseline\"><span data-check-review=\"restoreBaseline\">Восстановить baseline…</span></button>");
    if(session.report)actions.push("<button type=\"button\" data-project-check-action=\"export-report\"><span data-check-review=\"export\">Экспорт отчёта</span></button>","<button type=\"button\" data-project-check-action=\"delete-evidence-now\"><span data-check-review=\"deleteEvidence\">Удалить raw evidence</span></button>");
    if(!["stopped"].includes(session.phase))actions.push("<button type=\"button\" class=\"danger\" data-project-check-action=\"cancel-session\"><span data-check-review=\"cancelRollback\">Отменить с откатом изменений…</span></button>");
    return actions.length?checkGroup("recovery","История изменений и данные",`<div class="project-card-actions">${actions.join("")}</div>`,false):"";
  }
  function evidenceCaption(key,fallback,args={}){
    return `<span data-check-evidence-copy="${esc(key)}" data-check-evidence-args="${esc(JSON.stringify(args))}">${esc(fallback)}</span>`;
  }
  function localizeCheckEvidence(scope){
    for(const node of scope.querySelectorAll('[data-check-evidence-copy]')){
      workflowBind(node,'checks.evidence.'+node.dataset.checkEvidenceCopy,{args:JSON.parse(node.dataset.checkEvidenceArgs)});
    }
    const close=scope.querySelector('[data-check-evidence-close]');
    workflowBind(close,'checks.evidence.close',{attribute:'aria-label'});
  }
  function evidenceMarkup(session,finding){
    if(!session||!finding)return '';
    const proofs=(finding.evidenceIds||[]).map(id=>(session.evidence||[]).find(item=>item.evidenceId===id)).filter(Boolean);
    const anchor=finding.anchors?.[0]||null,inventoryFile=(session.inventory?.entries||[]).find(item=>item.path===anchor?.path);
    if(!proofs.length){
      const confirmation=finding.confirmation||'hypothesis';
      return `<article class="project-mode-card project-check-evidence" data-evidence-state="stale">
        <h3>${evidenceCaption('unmapped','Evidence не сопоставлено')}</h3>
        <p>${evidenceCaption('unmappedHint',`Находка сохранена как ${confirmation}; подтверждающего объекта в текущей проекции нет.`,{confirmation})}</p>
      </article>`;
    }
    return proofs.map(proof=>{
      const current=Boolean(proof.available!==false&&Number(proof.observedGeneration)===Number(session.generation)&&
        (!proof.projectFingerprint||proof.projectFingerprint===session.inventory?.fingerprint)&&
        (!anchor?.fileHash||anchor.fileHash===inventoryFile?.hash)&&(!proof.fileHash||proof.fileHash===inventoryFile?.hash)&&anchor?.state!=='stale');
      const sourcePath=anchor?.path||proof.path||'';
      const content=typeof proof.preview==='string'?proof.preview:proof.preview?JSON.stringify(proof.preview,null,2):proof.excerpt||proof.summary||proof.claim;
      let body=typeof proof.preview==='string'||content?esc(content):evidenceCaption('noRaw','Raw-содержимое не сохранено в проекции.');
      if(proof.available===false){
        const reason=proof.tombstone?.reason||'retention',hash=proof.tombstone?.hash||'—';
        body=evidenceCaption('deleted',`Удалено: ${reason}; hash ${hash}`,{reason,hash});
      }
      return `<article class="project-mode-card project-check-evidence" data-evidence-state="${current?'current':'stale'}">
        <h3>${current?evidenceCaption('current','Актуальное evidence'):evidenceCaption('stale','Evidence устарело или недоступно')}</h3>
        <div class="project-mode-facts"><span>ID</span><b>${esc(proof.evidenceId)}</b>
          ${evidenceCaption('method','Метод')}<b>${esc(proof.method||proof.type||'—')}</b>
          ${evidenceCaption('generation','Generation')}<b>${esc(proof.observedGeneration??'—')} / ${esc(session.generation??'—')}</b>
          ${evidenceCaption('file','Файл')}<b>${esc(sourcePath||'unmapped')}${anchor?.line?`:${esc(anchor.line)}`:''}</b>
          ${evidenceCaption('hash','Hash')}<b>${esc(anchor?.fileHash||proof.fileHash||'—')}</b></div>
        <pre>${body}</pre>
        ${sourcePath?`<button type="button" data-open-evidence-source="${esc(sourcePath)}" data-evidence-line="${esc(anchor?.line||proof.line||1)}" data-evidence-id="${esc(proof.evidenceId)}">${evidenceCaption('compare','Сравнить с текущим файлом')}</button>`:''}
      </article>`;
    }).join('');
  }
  let evidenceSourceRequest=0;
  async function openEvidenceSource(pathValue,lineValue,evidenceId){
    const origin=checkOperation(),request=++evidenceSourceRequest;
    const file=await window.desktopAPI?.codeMap?.readProjectFile?.(pathValue);
    if(request!==evidenceSourceRequest||!checkOperationVisible(origin)||state.checkSession?.sessionId!==origin.session?.sessionId)return;
    const proof=(state.checkSession?.evidence||[]).find(item=>item.evidenceId===evidenceId);
    const finding=(state.checkSession?.findings||[]).find(item=>(item.evidenceIds||[]).includes(evidenceId));
    const anchor=(finding?.anchors||[]).find(item=>item.path===pathValue);
    const recordedHash=proof?.fileHash||anchor?.fileHash||null,currentHash=file?.hash||null;
    const fresh=recordedHash===currentHash&&proof?.state!=='stale'&&anchor?.state!=='stale';
    const freshness=!recordedHash||!currentHash?evidenceCaption('freshUnknown','СВЕЖЕСТЬ НЕ ПОДТВЕРЖДЕНА'):
      fresh?evidenceCaption('freshMatch','АКТУАЛЬНО · хеш совпадает'):evidenceCaption('freshChanged','УСТАРЕЛО · хеш изменился');
    const lines=String(file?.content||'').split(/\r?\n/u),line=Math.max(1,Number(lineValue)||1),from=Math.max(0,line-8);
    const currentExcerpt=lines.slice(from,Math.min(lines.length,line+7)).map((value,index)=>`${from+index+1}: ${value}`).join('\n');
    const recorded=typeof proof?.preview==='string'?proof.preview:proof?.excerpt||proof?.summary||JSON.stringify(proof?.preview||{},null,2);
    const shownHash=hash=>hash?esc(hash):evidenceCaption('noHash','hash недоступен');
    dialog.innerHTML=`<form class="project-evidence-dialog" method="dialog"><header><div><h2>${evidenceCaption('comparisonTitle','Evidence и текущий файл')}</h2>
      <small>${esc(pathValue)}:${esc(line)} · ${evidenceCaption('readOnly','только чтение')} · ${freshness}</small></div>
      <button value="cancel" aria-label="Закрыть" data-check-evidence-close>×</button></header>
      <div class="project-evidence-compare"><section><strong>${evidenceCaption('savedProof','Сохранённое evidence')}</strong><code class="project-evidence-hash">${shownHash(recordedHash)}</code>
      <pre>${recorded?esc(recorded):evidenceCaption('noPreview','Нет текстового preview')}</pre></section>
      <section><strong>${evidenceCaption('currentFile','Текущий файл')}</strong><code class="project-evidence-hash">${shownHash(currentHash)}</code><pre>${esc(currentExcerpt)}</pre></section></div>
      <footer><button value="cancel" class="primary">${evidenceCaption('close','Закрыть')}</button></footer></form>`;
    localizeCheckEvidence(dialog);
    dialog.showModal();
  }
  function mountCheckComposer(previous,previousOwner){
    const shared=window.SharedChatView,fresh=chat.querySelector('[data-check-chat-form]');if(!shared||!fresh)return;
    let form=fresh;
    if(previous&&previousOwner===checkOwner()){
      const oldInput=previous.elements.message,newInput=fresh.elements.message;oldInput.disabled=newInput.disabled;oldInput.placeholder=newInput.placeholder;
      previous.querySelector('[type="submit"]').disabled=fresh.querySelector('[type="submit"]').disabled;fresh.replaceWith(previous);form=previous;
    }
    const root=state.checkOverview.projectRoot,owner=viewOwner,sessions=state.checkOverview.sessions||[],value=checkInput(),session=state.checkSession;
    const next=document.createElement('button');next.type='button';next.textContent='＋';next.dataset.checkChatCreate='';next.title='Подготовить другую проверку';next.setAttribute('aria-label',next.title);next.onclick=()=>{if(state.kind==='project-checks'&&viewOwner===owner)void prepareOtherCheck({}).catch(showCheckError);};
    const attach=document.createElement('button');attach.type='button';attach.dataset.checkChatAttach='';attach.title='Прикрепить материалы проверки';attach.setAttribute('aria-label',attach.title);
    attach.disabled=Boolean(session&&(session.readOnly||!['draft','reviewing-check-brief'].includes(session.phase)||session.advisorConversation?.messages?.length));
    attach.onclick=async()=>{const operation=checkOperation(),preparation=state.checkPreparation;try{const files=await window.desktopAPI.chooseFiles();if(!checkOperationVisible(operation)||state.checkSession?.sessionId!==operation.session?.sessionId||!operation.session&&state.checkPreparation!==preparation)return;const attachments=[...new Set([...(checkInput().attachments||[]),...(files||[]).map(file=>file.sourcePath).filter(Boolean)])];await queueCheckPatch({attachments});}catch(error){if(checkOperationVisible(operation))showCheckError(error);}};
    const materials=document.createElement('div');materials.className='project-chat-materials';for(const file of value.attachments||[]){const item=document.createElement('span');item.textContent=String(file);materials.append(item);}
    shared.mount({root:chat,shell:chat,history:chat.querySelector('.project-mode-chat-history'),form,input:form.elements.message,key:'check:'+checkOwner(),kind:'project-checks',execution:checkExecutionView(),onExecution:checkExecutionCommand,enableVoice:true,roleLabel:'Ассистент',attach,materials,footerLeft:next,
      navigation:{label:'Проверка проекта',placeholder:'Подготовка проверки',selectedId:session?.sessionId,items:sessions.map(item=>({id:item.sessionId,title:item.title})),onSelect:id=>{if(id&&state.kind==='project-checks'&&viewOwner===owner&&state.checkOverview?.projectRoot===root)void loadChecks({sessionId:id});}},
      send:form.querySelector('[type="submit"]'),onEnter:()=>{if(!form.elements.message.disabled)form.requestSubmit();}});
  }
  function renderChecks(){
    const activeElement=document.activeElement,activeKey=left.contains(activeElement)?activeElement.dataset.checkEdit:null,activeValue=activeKey?activeElement.value:null,selectionStart=activeKey&&activeElement.tagName==="TEXTAREA"?activeElement.selectionStart:null;
    const previousComposer=chat.querySelector("[data-check-chat-form]"),previousOwner=chat.dataset.checkOwner;rememberCheckLayout();const leftScroll=left.querySelector(".check-setup-scroll")?.scrollTop||0,rightScroll=right.querySelector(".project-mode-right-scroll")?.scrollTop||0;
    const session=state.checkSession,sessions=state.checkOverview?.sessions||[],findings=session?.findings||[],messages=session?.advisorConversation?.messages?.length?session.advisorConversation.messages:session?.quickSeries?.messages||session?.chatConversation?.messages||[],filters=state.checkFilters;
    const checkerIds=new Set(session?.checkerSnapshots?.map(item=>item.checkerId)||[]),checkers=state.checkOverview?.checkers||[];
    renderCheckSetup();
    canvas.innerHTML='<div class="check-canvas-caption">'+esc(session?.title||"Проверка проекта")+'</div>';
    const filtered=findings.filter(item=>(filters.severity==="all"||item.severity===filters.severity)&&(filters.confidence==="all"||item.confidence===filters.confidence)&&(filters.checker==="all"||item.checkerId===filters.checker)&&(filters.status==="all"||(item.state||"active")===filters.status)&&(filters.scope==="all"||findingScopeState(item)===filters.scope)&&(filters.autoFix==="all"||(filters.autoFix==="eligible")===findingAutoFixEligible(item))&&(!filters.query||`${item.claim} ${item.checkerId} ${item.criterionId} ${item.anchors?.map(anchor=>anchor.path).join(" ")}`.toLocaleLowerCase().includes(filters.query.toLocaleLowerCase()))),selected=findings.find(item=>item.findingId===state.selectedFindingId),coverage=session?.inventory?.coverage,criteria=session?.criteria||[],criteriaDone=criteria.filter(item=>["passed-no-findings","produced-finding","excluded"].includes(item.state)).length,pendingProposals=(session?.chatProposals||[]).filter(item=>item.state==="pending");
    const gapEntries=(session?.inventory?.entries||[]).filter(item=>["excluded","unsupported","unreadable"].includes(item.coverage)),attachmentEntries=session?.attachmentScope?.entries||[],coverageCard=session?.inventory?`<article class="project-mode-card"><h3><span data-check-work="coverage">Фактический охват</span></h3><div class="project-mode-facts"><span><span data-check-work="included">Включено</span></span><b>${esc(coverage?.included??"—")}</b><span><span data-check-work="excluded">Исключено</span></span><b>${esc(coverage?.excluded??0)}</b><span><span data-check-work="unsupported">Неподдерживаемо</span></span><b>${esc(coverage?.unsupported??0)}</b><span><span data-check-work="unreadable">Нечитаемо</span></span><b>${esc(coverage?.unreadable??0)}</b><span><span data-check-work="truncated">Обрезано</span></span><b>${esc(coverage?.truncated??0)}</b><span><span data-check-work="criteria">Критерии</span></span><b>${criteriaDone}/${criteria.length}</b></div>${attachmentEntries.length?`<details open><summary><span data-check-work="attachments">Явно добавленные вложения</span> · ${attachmentEntries.length}</summary><div class="project-check-gap-list">${attachmentEntries.map(item=>`<span>${esc(item.name)} · ${esc(item.relativePath)} · ${esc(item.status)} · ${esc(item.hash)}</span>`).join("")}</div></details>`:""}${gapEntries.length?`<details><summary><span data-check-work="showGaps">Показать пробелы</span> · ${gapEntries.length}</summary><div class="project-check-gap-list">${gapEntries.slice(0,200).map(item=>`<span>${esc(item.coverage)} · ${esc(item.path)}${item.reason?` · ${esc(item.reason)}`:""}</span>`).join("")}</div></details>`:""}${(session.runtimeGaps||[]).length?`<details><summary><span data-check-work="runtimeGaps">Пробелы выполнения</span> · ${session.runtimeGaps.length}</summary><div class="project-check-gap-list">${session.runtimeGaps.map(item=>`<span>${esc(item.reason||item)}${item.path?` · ${esc(item.path)}`:""}</span>`).join("")}</div></details>`:""}</article>`:"";
    const filterFields=[["severity","Важность",["all","critical","high","medium","low","info"]],["status","Состояние",["all","active","unverified","fixed-needs-recheck","verified","false-positive","deferred","excluded"]],["checker","Проверяющий",["all",...(session?.checkerSnapshots||[]).map(x=>x.checkerId)]],["scope","Привязка к коду",["all","mapped","unmapped","stale"]],["confidence","Уверенность",["all","high","medium","low"]],["autoFix","Исправление",["all","eligible","manual"]]];
    const filterBar=findings.length?'<input class="check-findings-search" type="search" data-check-filter="query" value="'+esc(filters.query)+'" placeholder="Поиск находок…" aria-label="Поиск находок">'+checkGroup("filters","Фильтры",'<div class="check-filter-fields">'+filterFields.map(([id,title,values])=>'<label><span data-check-work="filter.'+id+'">'+esc(title)+'</span><select data-check-filter="'+id+'">'+options(values,filters[id])+'</select></label>').join("")+'</div>',false):"";
    const history=session?.events?.length?`<details class="project-mode-card project-check-history"><summary><span data-check-work="sessionHistory">История сессии</span> · ${session.events.length}</summary>${session.events.slice(-40).reverse().map(item=>`<div><b>${esc(item.type)}</b><small>rev ${esc(item.revision)} · ${esc(item.at)}</small></div>`).join("")}</details>`:"";
    const receipts=session?.contextReceipts||[],latestReceipt=receipts.at(-1),deliveryCard=receipts.length?`<details class="project-mode-card"><summary><span data-check-work="delivery">Передача материалов</span> · ${receipts.length}</summary>${latestReceipt?`<div class="project-mode-facts"><span><span data-check-work="role">Роль</span></span><b>${checkRoleMarkup(latestReceipt.role)}</b><span><span data-check-work="model">Модель</span></span><b>${esc(latestReceipt.modelId||"—")}</b><span><span data-check-work="effort">Рассуждение</span></span><b>${checkEnumMarkup(latestReceipt.reasoningEffort||"—")}</b><span><span data-check-work="documents">Документы</span></span><b data-check-work="delivered" data-check-work-args="${esc(JSON.stringify({count:latestReceipt.documents?.length||0}))}">${esc(latestReceipt.documents?.length||0)} доставлено</b><span><span data-check-work="warnings">Предупреждения</span></span><b>${esc(latestReceipt.warnings?.length||0)}</b><span><span data-check-work="context">Контекст</span></span><b title="${esc(latestReceipt.contextHash)}">${esc(String(latestReceipt.contextHash||"").slice(0,20))}…</b></div><details><summary><span data-check-work="deliveryContents">Состав последней передачи</span></summary><div class="project-check-gap-list">${(latestReceipt.documents||[]).map(item=>`<span>✓ ${esc(item.label)} · <span data-check-byte-value="${esc(item.bytes||0)}">${esc(bytes(item.bytes))}</span></span>`).join("")}${(latestReceipt.warnings||[]).map(item=>`<span>⚠ ${esc(item.message||item.code)}</span>`).join("")}</div></details><small><span data-check-work="receiptHint">Квитанция создаётся только после реального ответа модели.</span></small>`:"<p><span data-check-work=\"notDelivered\">Модель ещё не получала материалы этой проверки.</span></p>"}</details>`:"";
    right.innerHTML=`<header class="project-mode-head"><div class="project-mode-head-row"><div><strong>Состояние проверки</strong><small>${session?checkPhaseMarkup(session.phase):"Подготовка нового запуска"}</small></div><button type="button" data-check-settings>⚙ Настройки</button></div></header><div class="project-mode-right-scroll">${session?`<article class="project-mode-card"><h3>${esc(session.title)}</h3><p>${esc(session.instruction||"")}</p><div class="project-mode-facts"><span><span data-check-work="phase">Фаза</span></span><b>${checkPhaseMarkup(session.phase)}</b><span><span data-check-work="mode">Режим</span></span><b>${checkViewSpan("mode."+(session.mode==="quick"?"quick":session.mode==="semantic"?"semantic":"structured"))}</b>${session.quickSeries?`<span><span data-check-work="passes">Проходы</span></span><b>${esc(session.quickSeries.completedPasses||0)}/${esc(session.quickSeries.totalPasses||0)}</b><span><span data-check-work="seriesResult">Итог серии</span></span><b>${esc(label(["paused","stopped"].includes(session.phase)?session.phase:session.quickSeries.state||"—"))}</b>`:""}</div></article>`:""}${!session?"<article class=\"project-mode-card\"><h3><span data-check-work=\"preparing\">Подготовка проверки</span></h3><p><span data-check-work=\"preparingHint\">Выберите параметры слева. Можно сразу начать или предварительно обсудить задание с Ассистентом.</span></p></article>":""}${deliveryCard}${coverageCard}${checkReviewMarkup(session)}<section class="project-mode-side-section check-findings"><header><strong><span data-check-work="findings">Находки</span></strong><small><span data-check-work="findingsCount" data-check-work-args="${esc(JSON.stringify({count:filtered.length,total:findings.length}))}">${filtered.length} из ${findings.length}</span></small></header>${filterBar}${filtered.map(item=>`<article class="project-mode-card project-mode-finding${item.findingId===state.selectedFindingId?" active":""}" data-project-finding="${esc(item.findingId)}" data-severity="${esc(item.severity)}"><h3>${esc(item.claim)}</h3><p>${checkEnumMarkup(item.severity)} · <span data-check-work="findingConfidence">уверенность</span> ${checkEnumMarkup(item.confidence)} · ${checkEnumMarkup(item.confirmation||"—")} · ${checkEnumMarkup(item.state||"active")}</p><small>${item.anchors?.[0]?.path?esc(item.anchors[0].path):'<span data-check-work="findingUnmapped">не сопоставлено</span>'}${item.anchors?.[0]?.line?`:${esc(item.anchors[0].line)}`:""}</small><div class="project-finding-actions">${[["active","Активна"],["false-positive","Ложная"],["deferred","Отложить"],["excluded","Исключить"]].map(([value,label])=>`<button type="button" data-finding-disposition="${value}" data-finding-id="${esc(item.findingId)}"${item.state===value?" disabled":""}>${label}</button>`).join("")}</div></article>`).join("")||"<div class=\"project-mode-empty\"><span data-check-work=\"empty\">Результаты появятся после проверки.</span></div>"}</section>${evidenceMarkup(session,selected)}${history}${checkRecoveryMarkup(session)}</div>`;
    if(session?.semanticBranches){const section=document.createElement("section");section.className="project-mode-side-section";section.innerHTML=`<header><strong>${checkViewSpan("semanticSections")}</strong><small>${session.semanticBranches.summary?esc(session.semanticBranches.summary):checkViewSpan("analysisContinues")}</small></header>${(session.semanticBranches.branches||[]).map(item=>`<article class="project-mode-card"><h3>${esc(item.title)}</h3><p>${esc(item.instruction)}</p><small><span data-check-branch-progress="${esc(item.branchId)}">${esc(window.ProjectCheckObservation.semanticProgress(session,item))}</span> · ${checkViewSpan("fileCount",{count:(item.paths||[]).length})}</small></article>`).join("")||'<div class="project-mode-empty">'+checkViewSpan('preparingSections')+'</div>'}`;right.querySelector(".project-mode-right-scroll")?.firstElementChild?.after(section);}
    if(!session?.inventory&&!findings.length)right.querySelector(".check-findings")?.remove();
    for(const card of right.querySelectorAll("[data-project-finding]")){
      const finding=findings.find(item=>item.findingId===card.dataset.projectFinding),actions=card.querySelector(".project-finding-actions");
      if(actions&&finding)actions.insertAdjacentHTML("beforeend",`<button type="button" data-propose-finding-fix="${esc(finding.findingId)}"${finding.state!=="active"?" disabled":""}><span data-check-work="addToPlan">В план</span></button>`);
    }
    const advisorPhase=!session||["draft","reviewing-check-brief","reviewing-findings"].includes(session.phase),canPost=(!session||Boolean(!session.readOnly&&(advisorPhase||session.mode!=="structured"||!session.pendingRun)))&&!checkPendingMessages.has(checkOwner());
    chat.innerHTML=`<div class="project-mode-chat-history codex-chat-history">${messages.map(item=>`<article class="codex-message ${item.role==="user"?"user":"assistant"}">${esc(item.text)}</article>`).join("")||`<div class="project-mode-empty">${advisorPhase?"Обсудите границы, запреты и ожидаемые доказательства до старта.":"Сообщения появятся по ходу проверки."}</div>`}${pendingProposals.map(item=>`<article class="project-mode-card project-check-proposal"><p>${esc(item.text)}</p><div class="project-card-actions"><button type="button" data-check-proposal="reject" data-proposal-id="${esc(item.proposalId)}">Отклонить</button><button type="button" class="primary" data-check-proposal="accept" data-proposal-id="${esc(item.proposalId)}">Принять</button></div></article>`).join("")}</div><form class="project-mode-composer codex-composer" data-check-chat-form><div class="project-mode-chat-context"><strong>${advisorPhase?"Ассистент проверки":"Ход проверки"}</strong><small>${esc(session?.title||"Новая проверка")}</small></div><div class="codex-chat-input-row"><div class="codex-chat-input-shell"><textarea class="codex-chat-input" name="message" placeholder="${advisorPhase?"Коротко уточните, что проверять и что не трогать…":"Добавление к следующему проходу…"}"${canPost?"":" disabled"}></textarea></div><div class="codex-chat-actions"><button class="primary" type="submit"${canPost?"":" disabled"}>Отправить ↑</button></div></div></form>`;
    chat.dataset.checkOwner=state.checkOverview.projectRoot+":"+(session?.sessionId||"preparation");chat.querySelector("textarea").value=checkComposerDrafts.get(chat.dataset.checkOwner)||"";mountCheckComposer(previousComposer,previousOwner);
    left.querySelector(".check-setup-scroll").scrollTop=leftScroll;right.querySelector(".project-mode-right-scroll").scrollTop=rightScroll;
    if(activeKey){const field=left.querySelector('[data-check-edit="'+activeKey+'"]');if(field){field.value=activeValue;field.focus({preventScroll:true});if(selectionStart!==null)field.setSelectionRange(selectionStart,selectionStart);}}
    renderCheckObservation();applyCheckMarkers();applyCheckLoadIndicators();
  }

  const checkObservationViews=new Map(),checkObservation=window.ProjectCheckObservation;
  function checkObservationView(){
    const key=checkOwner();if(!checkObservationViews.has(key)){
      let saved={};try{saved=JSON.parse(localStorage.getItem("vsc-check-observation:"+key)||"{}");}catch(_){}
      checkObservationViews.set(key,{projectId:viewBinding?.projectId,sessionId:state.checkSession?.sessionId,tab:["work","chats","history"].includes(saved.tab)?saved.tab:"work",query:saved.query||"",filter:saved.filter||"all",role:saved.role||"all",chatFilter:saved.chatFilter||"all",chatQuery:saved.chatQuery||"",historyFilter:saved.historyFilter||"all",seen:saved.seen||{},conversations:[],thread:null,centralThread:null,conversation:null,pending:new Map(),errors:{},revision:null,history:{items:[],cursor:null,loaded:false,unread:false},scroll:{},threadScroll:{}});
    }return checkObservationViews.get(key);
  }
  function persistCheckObservation(view){try{const {tab,query,filter,role,chatFilter,chatQuery,historyFilter,seen}=view;localStorage.setItem("vsc-check-observation:"+checkOwner(),JSON.stringify({tab,query,filter,role,chatFilter,chatQuery,historyFilter,seen}));}catch(_){} }
  function checkConversationNew(view,item){return Boolean(item.lastTurnId&&view.seen[item.threadId]!==item.lastTurnId);}
  function checkConversationMarkup(view){
    const thread=view.conversation;
    if(!thread||thread.threadId!==view.thread)return '<p class="project-mode-empty">'+checkViewSpan('chooseThread')+'</p>';
    const notice=thread.notice?thread.source==="saved"&&thread.readError
      ?`<p class="check-help" data-check-observation-notice="savedMessages" title="${esc(thread.readError.message)}">${esc(thread.notice)}</p>`
      :`<p class="check-help">${esc(thread.notice)}</p>`:"";
    return `<div class="check-thread-heading"><button type="button" data-check-thread-center="${esc(thread.threadId)}">${checkViewSpan("openCenter")}</button><button type="button" data-check-read-thread="${esc(thread.threadId)}">${checkViewSpan("refresh")}</button></div>${notice}<div class="check-thread-messages" data-check-thread-messages>${thread.messages.map(item=>`<article class="codex-message ${item.role==="user"?"user":"assistant"}"><small>${checkViewSpan("who."+(item.role==="user"?"user":item.role==="assistant"?"assistant":"system"))}</small><div data-check-opaque>${checkHistoryMessageMarkup(item)}</div></article>`).join("")||'<p class="project-mode-empty">'+checkViewSpan('noMessages')+'</p>'}</div>`;
  }
  function checkHistoryMarkup(view){
    const filters=[["all","Все записи"],["message","Сообщения"],["file","Файлы"],["check","Проверки"],["error","Ошибки"],["control","Управление"]];
    const options=filters.map(([id,title])=>`<option value="${id}"${view.historyFilter===id?" selected":""}>${title}</option>`).join("");
    const entries=view.history.items.map(item=>{
      const at=item.createdAt||item.at||"";
      const title=Object.hasOwn(checkViewFallbacks,"filterType."+item.type)?checkViewSpan("filterType."+item.type):esc(item.type);
      const files=(item.files||[]).map(file=>{
        const relativePath=file.relativePath||file.path;
        return `<button type="button" data-check-history-file="${esc(item.id)}" data-relative-path="${esc(relativePath)}"
          data-version-id="${esc(file.versionId||"")}">${esc(relativePath)}</button>`;
      }).join("");
      return `<article class="project-journal-entry"><div class="project-journal-entry-head"><strong>${title}</strong>
        <time datetime="${esc(at)}" data-journal-time>${esc(at)}</time></div>
        <p class="check-opaque-content">${journalMessageMarkup(item)}</p>${files}</article>`;
    }).join("");
    return `<div class="check-observation-filters">
      <select data-check-observation-field="historyFilter" aria-label="Тип записей истории">${options}</select>
      <button type="button" data-check-history-refresh>${checkViewSpan("refresh")}${view.history.unread?checkViewSpan("newSuffix"):""}</button>
      </div>${entries||`<p class="project-mode-empty">${checkViewSpan("historyEmpty")}</p>`}
      ${view.history.cursor!=null?`<button type="button" data-check-history-more>${checkViewSpan("earlier")}</button>`:""}`;
  }
  function renderCheckObservation(){
    if(state.kind!=="project-checks"||!state.checkOverview||!checkObservation)return;
    const session=state.checkSession,view=checkObservationView(),scroll=right.querySelector(".project-mode-right-scroll"),head=right.querySelector(".project-mode-head");if(!scroll||!head)return;
    let work=scroll.querySelector("[data-check-work-panel]");if(!work){work=document.createElement("div");work.dataset.checkWorkPanel="";while(scroll.firstChild)work.append(scroll.firstChild);scroll.append(work);}
    const oldScroll=scroll.scrollTop,counts=checkObservation.counts(state.checkOverview.sessions||[]),categories=[["all","Все"],["working","В работе"],["waiting","Ожидают"],["paused","На паузе"],["attention","Внимание"],["finished","Завершены"]];
    window.SidebarPanels.set(head,`<div class="project-right-tabs check-review-tabs" role="tablist" aria-label="Правая панель проверки">${[["work","Работа"],["chats","Чаты"],["history","История"]].map(([id,title])=>`<button type="button" role="tab" data-check-right-tab="${id}" aria-selected="${view.tab===id}"><span data-i18n-key="nav.${id}">${title}</span>${id==="chats"&&view.conversations.some(item=>checkConversationNew(view,item))?checkViewSpan("newSuffix"):""}${id==="history"&&view.history.unread?checkViewSpan("newSuffix"):""}</button>`).join("")}<button type="button" data-check-settings class="sidebar-right-gear" title="Настройки проверки" aria-label="Настройки проверки">⚙</button></div>`);
    let currentWork=work.querySelector('[data-check-current-work]');const current=checkObservation.currentWork(session||{}),error=session?.error?.message;
    if(current||error){if(!currentWork){currentWork=document.createElement('div');currentWork.dataset.checkCurrentWork='';currentWork.className='project-mode-card';work.prepend(currentWork);}window.SidebarPanels.set(currentWork,(current?'<small>'+esc(current)+'</small>':'')+(error?'<p class="project-mode-error" role="alert">'+esc(error)+'</p>':''));}else currentWork?.remove();
    window.SidebarPanels.rightHeader(right,{tabs:".project-right-tabs",gear:"[data-check-settings]"});
    work.hidden=view.tab!=="work";
    let workFilters=left.querySelector("[data-check-list-filters]");if(!workFilters)return;workFilters.className="check-observation-filters";
    const focused=document.activeElement,key=focused?.dataset?.checkObservationField,start=focused?.selectionStart;
    workFilters.innerHTML=`<input type="search" data-check-observation-field="query" aria-label="Поиск проверок" placeholder="Поиск проверок…" value="${esc(view.query)}"><select data-check-observation-field="filter" aria-label="Состояние проверок">${categories.map(([id,title])=>`<option value="${id}"${view.filter===id?" selected":""}>${title} · ${counts[id]}</option>`).join("")}</select>`;
    for(const button of left.querySelectorAll("[data-project-check-session]")){const item=(state.checkOverview.sessions||[]).find(value=>value.sessionId===button.dataset.projectCheckSession);button.hidden=!item||(view.filter!=="all"&&checkObservation.category(item)!==view.filter)||!String(item.title||"").toLowerCase().includes(view.query.toLowerCase());const card=button.closest("[data-check-session-card]");if(card)card.hidden=button.hidden;}
    let pane=scroll.querySelector("[data-check-observation-pane]");if(!pane){pane=document.createElement("div");pane.dataset.checkObservationPane="";scroll.append(pane);}pane.hidden=view.tab==="work";
    if(view.tab==="chats"){
      const roles=[...new Set(view.conversations.map(item=>item.role).filter(Boolean))],selected=view.conversations.filter(item=>(view.role==="all"||item.role===view.role)&&(view.chatFilter==="all"||view.chatFilter==="new"&&checkConversationNew(view,item)||view.chatFilter===item.state)&&`${item.preview} ${item.assignments.join(" ")} ${checkObservation.roles[item.role]||item.role}`.toLowerCase().includes(view.chatQuery.toLowerCase()));
      pane.innerHTML=`<div class="check-observation-filters check-conversation-filters"><div class="check-conversation-search-row"><input type="search" data-check-observation-field="chatQuery" value="${esc(view.chatQuery)}" aria-label="Поиск разговоров" placeholder="Поиск разговоров…"><button type="button" data-check-conversations-refresh>${checkViewSpan("refresh")}</button></div><select data-check-observation-field="role" aria-label="Участник"><option value="all">Все участники</option>${roles.map(role=>`<option value="${esc(role)}"${view.role===role?" selected":""}>${esc(checkObservation.roles[role]||role)}</option>`).join("")}</select><select data-check-observation-field="chatFilter" aria-label="Состояние разговоров">${[["all","Все разговоры"],["new","С новым"],["working","В работе"],["completed","Завершённые"]].map(([id,title])=>`<option value="${id}"${view.chatFilter===id?" selected":""}>${title}</option>`).join("")}</select></div>${selected.map(item=>`<button type="button" class="check-conversation${view.thread===item.threadId?" active":""}" data-check-read-thread="${esc(item.threadId)}"><strong>${checkRoleMarkup(item.role)}${checkConversationNew(view,item)?checkViewSpan("newSuffix"):""}</strong><small>${esc((item.titles||[]).join(" · "))}</small><span>${item.preview?esc(item.preview):checkViewSpan("noReply")}</span><small>${item.profileSource==="configured"?checkViewSpan("configured"):""}${item.modelId?esc(item.modelId):checkViewSpan("noModel")}${item.reasoningEffort?" · "+esc(item.reasoningEffort):""} · ${'<span data-check-conversation-state="'+esc(item.state)+'">'+esc(checkObservation.conversationState(item.state))+'</span>'}</small></button>`).join("")||'<p class="project-mode-empty">'+checkViewSpan('noConversations')+'</p>'}${checkConversationMarkup(view)}`;
    }else if(view.tab==="history")pane.innerHTML=checkHistoryMarkup(view);
    if(view.tab!=="work"){
      const failures=Object.entries(view.errors).map(([name,error])=>`<p class="project-mode-error" role="status">
        <span data-check-observation-notice="${esc(error.key)}" title="${esc(error.diagnostic)}">${esc(error.fallback)}</span>
        <button type="button" data-check-observation-retry="${esc(name)}"${view.pending.has(name)?" disabled":""}>${checkViewSpan("retry")}</button></p>`).join("");
      const pending=view.pending.size?'<small class="check-help">'+checkViewSpan("loading")+'</small>':"";
      pane.insertAdjacentHTML("afterbegin",failures+pending);
    }
    if(key){const field=(key==="query"||key==="filter"?left:right).querySelector(`[data-check-observation-field="${key}"]`);if(field){field.focus({preventScroll:true});if(start!=null&&field.setSelectionRange)field.setSelectionRange(start,start);}}
    const messages=right.querySelector("[data-check-thread-messages]");if(messages)messages.scrollTop=view.threadScroll[view.thread]||0;
    if(session&&view.revision!==session.revision&&!view.pending.has("conversations"))void loadCheckObservation("conversations");
    if(session&&view.tab==="history"&&!view.history.loaded&&!view.pending.has("history"))void loadCheckObservation("history");
    if(session&&view.thread&&view.conversation?.threadId!==view.thread&&!view.pending.has("thread")&&!view.errors.thread)void loadCheckObservation("thread");
    renderCheckCentralConversation(view);
    scroll.scrollTop=oldScroll;localizeCheckPresentation();
  }
  function renderCheckCentralConversation(view){
    const session=state.checkSession;if(!session)return;
    chat.classList.add("check-observed-chat");
    let toolbar=chat.querySelector("[data-check-conversation-toolbar]");if(!toolbar){toolbar=document.createElement("div");toolbar.dataset.checkConversationToolbar="";toolbar.className="check-conversation-toolbar";chat.prepend(toolbar);}
    toolbar.innerHTML=`<select data-check-central-thread aria-label="Разговор проверки"><option value="">Ассистент</option>${view.conversations.map(item=>`<option value="${esc(item.threadId)}"${view.centralThread===item.threadId?" selected":""}>${esc(checkObservation.roles[item.role]||item.role||"Участник")} · ${esc((item.titles||[]).join(" · "))}</option>`).join("")}</select>`;
    const composer=chat.querySelector("[data-check-chat-form]"),history=chat.querySelector(".project-mode-chat-history");
    if(composer)composer.hidden=Boolean(view.centralThread);if(history)history.hidden=Boolean(view.centralThread);
    let transcript=chat.querySelector("[data-check-central-transcript]");if(!transcript){transcript=document.createElement("div");transcript.dataset.checkCentralTranscript="";transcript.className="project-mode-chat-history codex-chat-history";chat.append(transcript);}transcript.hidden=!view.centralThread;
    if(view.centralThread)transcript.innerHTML=view.conversation?.threadId===view.centralThread?`<small>${checkViewSpan("observe")}</small>${view.conversation.messages.map(item=>`<article class="codex-message ${item.role==="user"?"user":"assistant"}">${checkHistoryMessageMarkup(item)}</article>`).join("")}`:'<p class="project-mode-empty">'+checkViewSpan('loadingThread')+'</p>';
    localizeCheckPresentation();
  }
  async function loadCheckObservation(name,{threadId=null,more=false}={}){
    const operation=checkOperation(),session=operation.session;if(!session)return;
    const view=checkObservationView();if(view.pending.has(name))return view.pending.get(name);
    delete view.errors[name];
    if(name==="conversations")view.revision=session.revision;
    if(name==="history")view.history.loaded=true;
    const raw=name==="conversations"?checksApi.conversations(session.sessionId,operation.binding):name==="thread"?checksApi.conversation(session.sessionId,threadId||view.thread,operation.binding):checksApi.journalPage(session.sessionId,{filter:view.historyFilter,cursor:more?view.history.cursor:null,limit:30},operation.binding);
    const owned=()=>checkOperationVisible(operation)&&checkObservationView()===view;
    let timer,expired=false;const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>{expired=true;reject(new Error("Загрузка задержалась. Другие разделы доступны."));},30000);});
    const pending=(async()=>{try{
      const value=await Promise.race([raw,timeout]);if(!owned())return;
      if(name==="conversations"){view.conversations=value||[];view.revision=session.revision;}
      else if(name==="thread"){
        if(value.threadId!==view.thread&&value.threadId!==view.centralThread)return;view.conversation=value;const item=view.conversations.find(item=>item.threadId===value.threadId);if(item?.lastTurnId)view.seen[value.threadId]=item.lastTurnId;persistCheckObservation(view);
      }else{view.history.items=more?[...view.history.items,...value.items]:value.items;view.history.cursor=value.cursor;view.history.loaded=true;view.history.unread=false;}
    }catch(error){
      if(owned()){
        const diagnostic=String(error?.message||error);
        const fallback=expired?diagnostic:{
          conversations:"Не удалось загрузить список разговоров.",
          thread:"Не удалось загрузить разговор.",
          history:"Не удалось загрузить историю проверки."
        }[name];
        view.errors[name]={key:expired?"timeout":name,diagnostic,fallback};
      }
    }finally{clearTimeout(timer);if(!expired)view.pending.delete(name);if(owned())renderCheckObservation();}})();
    view.pending.set(name,pending);renderCheckObservation();
    if(expired)return pending;
    void Promise.resolve(raw).finally(()=>{if(view.pending.get(name)===pending){view.pending.delete(name);if(owned())renderCheckObservation();}}).catch(()=>{});
    return pending;
  }

  for(const pane of [left,right])pane.addEventListener("click",event=>{
    if(state.kind!=="project-checks")return;const view=checkObservationView(),target=event.target.closest("button");if(!target)return;
    const scroll=right.querySelector(".project-mode-right-scroll"),messages=right.querySelector("[data-check-thread-messages]");if(messages)view.threadScroll[view.thread]=messages.scrollTop;
    if(target.dataset.checkRightTab){view.scroll[view.tab]=scroll?.scrollTop||0;view.tab=target.dataset.checkRightTab;persistCheckObservation(view);renderCheckObservation();if(scroll)scroll.scrollTop=view.scroll[view.tab]||0;}
    if(target.dataset.checkSessionControl){const operation=checkOperation(),id=target.dataset.sessionId;target.disabled=true;void checksApi.session(id,operation.binding).then(session=>checksApi.command({sessionId:id,type:target.dataset.checkSessionControl,expectedRevision:session.revision,commandId:crypto.randomUUID()},operation.binding)).then(()=>{if(checkOperationVisible(operation))return loadChecks({sessionId:operation.session?.sessionId});}).catch(error=>{if(checkOperationVisible(operation))showCheckError(error);}).finally(()=>{if(target.isConnected)target.disabled=false;});}
    if(target.dataset.checkReadThread){view.thread=target.dataset.checkReadThread;void loadCheckObservation("thread",{threadId:view.thread});}
    if(target.dataset.checkThreadCenter){const field=chat.querySelector("textarea");if(field)checkComposerDrafts.set(checkOwner(),field.value);view.centralThread=target.dataset.checkThreadCenter;renderCheckCentralConversation(view);}
    if(target.hasAttribute("data-check-conversations-refresh"))void loadCheckObservation("conversations");
    if(target.hasAttribute("data-check-history-refresh"))void loadCheckObservation("history");
    if(target.hasAttribute("data-check-history-more"))void loadCheckObservation("history",{more:true});
    if(target.dataset.checkObservationRetry)void loadCheckObservation(target.dataset.checkObservationRetry);
    if(target.dataset.checkHistoryFile){
      const operation=checkOperation(),relativePath=target.dataset.relativePath,versionId=target.dataset.versionId||null;
      const request={entryId:target.dataset.checkHistoryFile,relativePath,versionId};
      if(!operation.session)return;
      const visible=()=>checkOperationVisible(operation)&&state.checkSession?.sessionId===operation.session.sessionId;
      void openJournalFile(relativePath,versionId,visible,
        ()=>checksApi.journalFile(operation.session.sessionId,request,operation.binding));
    }
  });
  function changeCheckObservationField(event){if(state.kind!=="project-checks")return;const field=event.target.dataset?.checkObservationField;if(!field)return;const view=checkObservationView();view[field]=event.target.value;persistCheckObservation(view);if(field==="historyFilter")void loadCheckObservation("history");else renderCheckObservation();}
  for(const pane of [left,right])pane.addEventListener("input",event=>{if(event.target.tagName==="INPUT")changeCheckObservationField(event);});
  for(const pane of [left,right])pane.addEventListener("change",changeCheckObservationField);
  chat.addEventListener("change",event=>{if(state.kind!=="project-checks"||!event.target.matches("[data-check-central-thread]"))return;const view=checkObservationView(),field=chat.querySelector("textarea");if(field)checkComposerDrafts.set(checkOwner(),field.value);view.centralThread=event.target.value||null;if(view.centralThread){view.thread=view.centralThread;void loadCheckObservation("thread",{threadId:view.centralThread});}renderCheckCentralConversation(view);});
  async function rawCheckCommand(type,extra={},operation=checkOperation()){if(!operation.session)return null;return checksApi.command({type,sessionId:operation.session.sessionId,expectedRevision:operation.session.revision,commandId:crypto.randomUUID(),...extra},operation.binding);}
  async function executeCheckCommand(id,type,extra={},operation=checkOperation()){
    if(!id)return null;
    const current=await checksApi.session(id,operation.binding);
    const result=await checksApi.command({type,sessionId:id,expectedRevision:current.revision,commandId:crypto.randomUUID(),...extra},operation.binding);
    if(checkOperationVisible(operation)&&state.checkSession?.sessionId===id)await loadChecks({sessionId:id,findingId:state.selectedFindingId});
    return result;
  }
  async function checkCommand(type,extra={}){return executeCheckCommand(state.checkSession?.sessionId,type,extra);}
  function checkSettingsTabs(tab){
    const form=settingsDialog.querySelector("[data-check-settings-form]");if(!form)return;
    for(const panel of form.querySelectorAll("[data-check-settings-panel]"))panel.hidden=panel.dataset.checkSettingsPanel!==tab;
    for(const button of form.querySelectorAll("[data-check-settings-tab]")){button.classList.toggle("active",button.dataset.checkSettingsTab===tab);button.setAttribute("aria-selected",String(button.dataset.checkSettingsTab===tab));}
  }
  function localizeCheckSettings(){
    const form=settingsDialog.querySelector('[data-check-settings-form]'),i18n=window.CanvasI18n;if(!form||!i18n?.getState().applied)return;
    const bind=(selector,key,options)=>{for(const target of form.querySelectorAll(selector))i18n.bind(target,key,options);};
    const caption=(selector,key,options)=>{for(const target of form.querySelectorAll(selector)){const label=target.closest('label'),node=label&&[...label.childNodes].find(node=>node.nodeType===3&&node.nodeValue.trim());if(node)i18n.bind(label,key,{...options,textNode:node});}};
    bind('h2','checks.settings.title');bind('header small','checks.settings.'+(settingsDialog.checkLocaleEditable?'editable':'readonly'));bind('header button[value="cancel"]','action.close',{attribute:'aria-label'});bind('footer button[value="cancel"]','action.close');bind('[data-check-settings-save]','workflow.settings.save');bind('.project-settings-tabs','checks.settings.sections',{attribute:'aria-label'});
    for(const button of form.querySelectorAll('[data-check-settings-tab]'))i18n.bind(button,'checks.settings.tab.'+button.dataset.checkSettingsTab);
    for(const [panel,key]of [['models','modelsHelp'],['prompts','promptsHelp'],['environment','environmentHelp']])bind('[data-check-settings-panel="'+panel+'"] > p.project-settings-help:not(.project-settings-warning)','checks.settings.'+key);
    if(state.modelCatalogError)bindModelCatalogWarning(form.querySelector('.project-settings-warning'),i18n);
    for(const card of form.querySelectorAll('[data-check-role-profile],[data-check-prompt-role]')){
      const role=card.dataset.checkRoleProfile||card.dataset.checkPromptRole,prefix='checks.role.'+role;
      i18n.bind(card.querySelector('.check-role-title strong'),prefix+'.title');i18n.bind(card.querySelector('.check-role-title small'),prefix+'.description');
      if(card.dataset.checkRoleProfile){const args=()=>({description:i18n.t(prefix+'.description'),scope:i18n.t('models.roleScopeHelp')});i18n.bind(card.querySelector('.check-role-title'),'checks.settings.roleTooltip',{attribute:'title',args});i18n.bind(card.querySelector('.check-role-title'),'checks.settings.roleAccessible',{attribute:'aria-description',args});i18n.bind(card.querySelector('[data-check-role-model]').closest('label').querySelector('.sr-only'),'settings.model');i18n.bind(card.querySelector('[data-check-role-effort]').closest('label').querySelector('.sr-only'),'models.depth');}
    }
    for(const [selector,key]of [['[data-check-role-prompt]','template'],['[data-check-role-instruction]','addition'],['[data-check-role-instruction-file]','importText'],['[data-checker-policy="network"]','network'],['[data-checker-policy="visual"]','visual']])caption(selector,'checks.settings.'+key);
    for(const option of form.querySelectorAll('[data-check-role-prompt] option'))i18n.bind(option,'checks.settings.'+option.value);
    for(const option of form.querySelectorAll('[data-checker-policy] option'))i18n.bind(option,'checks.settings.policy.'+option.value);
    for(const checker of state.checkOverview?.checkers||[]){const key=labels.checkerKey?.(checker),card=key&&form.querySelector('[data-checker-setup="'+CSS.escape(checker.checkerId)+'"]');if(card){i18n.bind(card.querySelector('.check-role-title strong'),key+'.title');i18n.bind(card.querySelector('.check-role-title small'),key+'.description');}}
    bind('[data-copy-project-checker]','checks.settings.copy');bind('[data-check-settings-import]','checks.settings.import');bind('.check-methods legend','checks.settings.methods');
    for(const method of form.querySelectorAll('input[name="method"]')){
      const key='checks.settings.method.'+method.value,unavailable=state.checkOverview?.methodAvailability?.[method.value]?.available===false;
      caption('input[name="method"][value="'+method.value+'"]',unavailable?'checks.settings.methodUnavailable':key,unavailable?{args:()=>({method:i18n.t(key)})}:{});
    }
    for(const name of ['retryBudget','endpoints','dataClasses','commandExecutable','commandArguments','commandCwd','httpUrl','httpMethod','httpHeaders','httpBody','visualUrl','visualHtmlPath','visualViewports','visualStates','visualStateSelectors'])caption('[name="'+name+'"]','checks.settings.field.'+name);
    for(const kind of ['command','http','visual']){
      caption('[name="'+kind+'Timeout"]','checks.settings.field.timeout');
      for(const [suffix,key]of [['Workspace','workspace'],['Profile','profile'],['Class','class'],['Environment','environment'],['Services','services'],['Cleanup','cleanup'],['SideEffects','sideEffects']])caption('[name="'+kind+suffix+'"]','checks.settings.field.'+key);
      const field=form.querySelector('[name="'+kind+'Workspace"]'),group=field?.closest('details');if(group)i18n.bind(group.querySelector(':scope > summary > span'),'checks.settings.group.environment');
      const method=form.querySelector('[name="'+(kind==='command'?'commandExecutable':kind==='http'?'httpUrl':'visualUrl')+'"]')?.closest('details');if(method)i18n.bind(method.querySelector(':scope > summary > span'),'checks.settings.group.'+kind);
    }
    i18n.bindMarked(form);
  }
  window.CanvasI18n?.subscribe(()=>localizeCheckSettings());
  async function openCheckSettings(guard=()=>true){
    const owner=viewOwner,sessionAtRequest=state.checkSession;if(state.kind!=="project-checks"||!guard())return;
    await Promise.all([checkDraftSaveFor(state.checkOverview?.projectRoot).catch(()=>{}),refreshModelCatalog()]);
    if(viewOwner!==owner||state.kind!=="project-checks"||state.checkSession!==sessionAtRequest||!guard())return;
    const session=state.checkSession,value=checkInput(),editable=!session||(!session.readOnly&&["draft","reviewing-check-brief"].includes(session.phase)&&!session.pendingRun),disabled=editable?"":" disabled",policyValues=[["forbidden","Запрещено"],["allowed-if-needed","При необходимости"],["required","Обязательно"]];
    const selectOptions=(values,selected)=>values.map(([id,title])=>'<option value="'+id+'"'+(id===selected?' selected':'')+'>'+title+'</option>').join("");
    const roles=[["advisor","Ассистент проверки","Обсуждение задания и согласование находок"],["checkers","Проверяющие","Поиск проблем и быстрые проходы"],["analysis","Анализ и планирование","Охват, группировка причин и план исправлений"],["specAuthor","Автор спецификаций","Подробное задание исполнителю для каждого шага"],["specAnalyzer","Анализ спецификаций","Поиск пересечений в полном наборе SPEC"],["specEditor","Редактор спецификаций","Адресное устранение найденных противоречий"],["executor","Исполнитель исправлений","Внесение изменений"],["control","Контроль результата","Проверка SPEC и выполненных шагов"]];
    const models='<p class="project-settings-help">Модель и глубина рассуждения для каждой роли. Вариант «Модель приложения» использует общую настройку.</p>'+(state.modelCatalogError?'<p class="project-settings-help project-settings-warning" role="status">Актуальный каталог временно недоступен: '+esc(state.modelCatalogError.diagnostic)+' Сохранённые значения оставлены без изменений.</p>':'')+'<div class="settings-model-grid">'+roles.map(([id,title,description])=>{const p=value.roleProfiles?.[id]||{};return '<section class="check-role-row settings-model-card" data-check-role-profile="'+id+'"><div class="check-role-title"><strong>'+title+'</strong><small>'+description+'</small></div>'+settingsRoleHelp('check-'+id,title,description)+'<label><span class="sr-only">Модель</span><select data-check-role-model'+disabled+'>'+modelOptions(p.modelId||"",{allowAuto:true})+'</select></label><label><span class="sr-only">Глубина</span><select data-check-role-effort'+disabled+'>'+reasoningOptions(p.modelId||"",p.reasoningEffort||"",{allowAuto:true})+'</select></label></section>';}).join("")+'</div>';
    const prompts='<p class="project-settings-help">Выберите шаблон и при желании добавьте пожелания конкретной роли. Само задание проверки задаётся слева или обсуждается с Ассистентом. Дополнения сохраняются кнопкой «Сохранить».</p>'+roles.map(([id,title,description])=>'<section class="check-role-row check-prompt-row" data-check-prompt-role="'+id+'"><div class="check-role-title"><strong>'+title+'</strong><small>'+description+'</small></div><label>Шаблон инструкции<select data-check-role-prompt'+disabled+'>'+selectOptions([["standard","Стандартная"],["evidence-first","С акцентом на доказательства"]],value.roleProfiles?.[id]?.promptId||"standard")+'</select></label><label>Дополнение к инструкции<textarea data-check-role-instruction rows="3" maxlength="20000"'+disabled+'>'+esc(value.roleProfiles?.[id]?.instruction||"")+'</textarea></label><label>Импорт TXT / MD<input type="file" data-check-role-instruction-file accept=".txt,.md"'+disabled+'></label></section>').join("");
    const checkers=(state.checkOverview?.checkers||[]).map(item=>{const p=value.checkerPolicies?.[item.checkerId]||{};return '<section class="check-role-row" data-checker-setup="'+esc(item.checkerId)+'"><div class="check-role-title"><strong>'+esc(item.title)+'</strong><small>'+esc(item.description||"")+'</small></div><label>Сеть<select data-checker-policy="network"'+disabled+'>'+selectOptions(policyValues,p.network||"forbidden")+'</select></label><label>Интерфейс<select data-checker-policy="visual"'+disabled+'>'+selectOptions(policyValues,p.visual||"forbidden")+'</select></label><button type="button" data-copy-project-checker="'+esc(item.checkerId)+'">Создать копию</button></section>';}).join("")+'<button type="button" data-check-settings-import'+disabled+'>Импортировать шаблон…</button>';
    const textarea=(name,title,text,rows=3)=>'<label>'+title+'<textarea name="'+name+'" rows="'+rows+'"'+disabled+'>'+esc(text||"")+'</textarea></label>';
    const field=(name,title,text,type="text")=>'<label>'+title+'<input name="'+name+'" type="'+type+'" value="'+esc(text??"")+'"'+disabled+'></label>';
    const methods='<fieldset class="check-methods"><legend>Разрешённые способы проверки</legend>'+[["static-read","Чтение кода"],["command","Команды"],["http","HTTP-запросы"],["visual","Визуальная проверка"]].map(([id,title])=>{const unavailable=state.checkOverview?.methodAvailability?.[id]?.available===false;return '<label><input type="checkbox" name="method" value="'+id+'"'+((value.allowedMethods||["static-read"]).includes(id)?' checked':'')+(unavailable?' disabled':disabled)+'>'+title+(unavailable?' · недоступно':'')+'</label>';}).join("")+'</fieldset>'+field("retryBudget","Повторов исправления шага",value.retryBudget??2,"number")+textarea("endpoints","Разрешённые адреса · по одному на строку",(value.endpoints||[]).join("\n"))+textarea("dataClasses","Классы данных",(value.dataClasses||[]).join("\n"));
    const dynamic=value.dynamic||{},command=dynamic.command||{},http=dynamic.http||{},visual=dynamic.visual||{};
    const json=(v,fallback)=>JSON.stringify(v??fallback,null,2);
    const commonEnvironment=(kind,value)=>checkGroup("environment-"+kind,"Окружение и службы",field(kind+"Workspace","Рабочая среда",value.executionWorkspace||"ephemeral-copy")+field(kind+"Profile","Профиль среды",value.profile||"disposable")+field(kind+"Class","Тип среды",value.environmentClass||"isolated")+textarea(kind+"Environment","Переменные · ИМЯ=значение",(value.environment||[]).join("\n"))+textarea(kind+"Services","Службы · JSON-массив",json(value.services,[]))+textarea(kind+"Cleanup","Завершение служб · JSON-массив",json(value.cleanup,[]))+textarea(kind+"SideEffects","Побочные эффекты · по одному на строку",(value.sideEffects||[]).join("\n")),false);
    const environment='<p class="project-settings-help">Дополнительные параметры для исполняемых методов. Меняйте только для используемого способа проверки.</p>'+checkGroup("method-command","Команды",field("commandExecutable","Исполняемый файл",command.argv?.[0]||"")+textarea("commandArguments","Аргументы · по одному на строку, без кавычек",(command.argv||[]).slice(1).join("\n"))+field("commandCwd","Рабочий каталог",command.cwd||".")+field("commandTimeout","Ожидание, мс",command.timeoutMs||120000,"number")+commonEnvironment("command",command),true)+checkGroup("method-http","HTTP",field("httpUrl","Адрес",http.url)+field("httpMethod","Метод",http.httpMethod||"GET")+textarea("httpHeaders","Заголовки · Имя: значение",window.ProjectCheckMethodFields.formatPairs(http.headers))+textarea("httpBody","Тело запроса",http.body)+field("httpTimeout","Ожидание, мс",http.timeoutMs||30000,"number")+commonEnvironment("http",http),false)+checkGroup("method-visual","Интерфейс",field("visualUrl","Адрес страницы",visual.url)+field("visualHtmlPath","Локальная HTML-страница",visual.htmlPath)+textarea("visualViewports","Размеры окон · ширина × высота",window.ProjectCheckMethodFields.formatViewports(visual.viewports||[{width:1440,height:900}]))+textarea("visualStates","Состояния · по одному на строку",(visual.states||["default"]).join("\n"))+textarea("visualStateSelectors","Селекторы · состояние: селектор",window.ProjectCheckMethodFields.formatPairs(visual.stateSelectors))+field("visualTimeout","Ожидание, мс",visual.timeoutMs||120000,"number")+commonEnvironment("visual",visual),false);
    const tabs=[["models","Модели",models],["prompts","Инструкции",prompts],["checkers","Проверяющие",checkers],["methods","Методы и доступ",methods],["environment","Параметры среды",environment]];
    settingsDialog.innerHTML='<form method="dialog" data-check-settings-form class="settings-tabbed-form"><header><div><h2>Настройки проверки</h2><small>'+(editable?'Для подготавливаемой проверки':'Параметры текущего запуска · только чтение')+'</small></div><button value="cancel" aria-label="Закрыть">×</button></header><nav class="project-settings-tabs" aria-label="Разделы настроек">'+tabs.map(([id,title])=>'<button type="button" data-check-settings-tab="'+id+'">'+title+'</button>').join("")+'</nav><section class="project-settings-body">'+tabs.map(([id,,body])=>'<div class="check-settings-panel" data-check-settings-panel="'+id+'">'+body+'</div>').join("")+'</section><footer><button value="cancel">Закрыть</button>'+(editable?'<button type="button" class="primary" data-check-settings-save>Сохранить настройки</button>':'')+'<span class="check-settings-error" role="alert"></span></footer></form>';
    settingsDialog.dataset.checkOwner=checkOwner();settingsDialog.checkSettingsBaseline=structuredClone(value);settingsDialog.checkSettingsRevision=session?.revision??null;settingsDialog.checkLocaleEditable=editable;window.SidebarPanels.compactModels(settingsDialog);localizeCheckSettings();checkSettingsTabs("models");settingsDialog.showModal();
  }
  async function importCheckRoleInstruction(input){
    const file=input.files?.[0],form=input.closest("[data-check-settings-form]"),field=input.closest("[data-check-prompt-role]")?.querySelector("[data-check-role-instruction]"),owner=settingsDialog.dataset.checkOwner;
    if(!file||!form||!field)return;
    try{
      if(!/\.(txt|md)$/iu.test(file.name)||file.size>100000)throw new Error("Выберите небольшой текстовый файл TXT или MD.");
      const text=await file.text();if(text.length>20000)throw new Error("Дополнение к инструкции: не более 20 000 символов.");
      if(!field.isConnected||settingsDialog.querySelector("[data-check-settings-form]")!==form||settingsDialog.dataset.checkOwner!==owner||checkOwner()!==owner)return;
      field.value=text;showCheckSettingsMessage(form,"");
    }catch(error){if(form.isConnected&&settingsDialog.querySelector("[data-check-settings-form]")===form)showCheckSettingsFailure(form,error,true);}
    finally{input.value="";}
  }
  async function saveCheckSettings(){
    const form=settingsDialog.querySelector("[data-check-settings-form]"),ownerAtRequest=settingsDialog.dataset.checkOwner,valuesAtRequest=[...form.querySelectorAll("input,select,textarea")].map(el=>[el.value,el.checked]);
    if(settingsDialog.dataset.checkOwner!==checkOwner())throw new Error("Выбрана другая проверка. Откройте её настройки.");
    const data=new FormData(form),value=checkInput(),checkerPolicies=Object.fromEntries([...form.querySelectorAll("[data-checker-setup]")].map(root=>[root.dataset.checkerSetup,{network:root.querySelector('[data-checker-policy="network"]').value,visual:root.querySelector('[data-checker-policy="visual"]').value}]));
    const roleProfiles=Object.fromEntries([...form.querySelectorAll("[data-check-role-profile]")].map(root=>[root.dataset.checkRoleProfile,{modelId:root.querySelector("[data-check-role-model]").value.trim(),reasoningEffort:root.querySelector("[data-check-role-effort]").value,promptId:form.querySelector('[data-check-prompt-role="'+root.dataset.checkRoleProfile+'"] [data-check-role-prompt]').value,instruction:form.querySelector('[data-check-prompt-role="'+root.dataset.checkRoleProfile+'"] [data-check-role-instruction]').value}]));
    const dynamic=structuredClone(value.dynamic||{});
    dynamic.command={...dynamic.command,argv:window.ProjectCheckMethodFields.argumentsFrom(data.get("commandExecutable"),data.get("commandArguments")),cwd:String(data.get("commandCwd")||"."),timeoutMs:Number(data.get("commandTimeout"))||120000};
    dynamic.http={...dynamic.http,url:String(data.get("httpUrl")||""),httpMethod:String(data.get("httpMethod")||"GET"),headers:window.ProjectCheckMethodFields.pairsFrom(data.get("httpHeaders"),dynamic.http?.headers),body:String(data.get("httpBody")||""),timeoutMs:Number(data.get("httpTimeout"))||30000};
    dynamic.visual={...dynamic.visual,url:String(data.get("visualUrl")||""),htmlPath:String(data.get("visualHtmlPath")||""),viewports:window.ProjectCheckMethodFields.viewportsFrom(data.get("visualViewports")),states:lines(data.get("visualStates")),stateSelectors:window.ProjectCheckMethodFields.pairsFrom(data.get("visualStateSelectors"),dynamic.visual?.stateSelectors)};
    for(const kind of ["command","http","visual"])dynamic[kind]={...dynamic[kind],executionWorkspace:String(data.get(kind+"Workspace")||"ephemeral-copy"),profile:String(data.get(kind+"Profile")||"disposable"),environmentClass:String(data.get(kind+"Class")||"isolated"),environment:lines(data.get(kind+"Environment")),services:jsonArray(form,kind+"Services"),cleanup:jsonArray(form,kind+"Cleanup"),sideEffects:lines(data.get(kind+"SideEffects"))};
    dynamic.visual.timeoutMs=Number(data.get("visualTimeout"))||120000;
    const full={retryBudget:Number(data.get("retryBudget"))||0,endpoints:lines(data.get("endpoints")),dataClasses:lines(data.get("dataClasses")),checkerPolicies,roleProfiles,dynamic,allowedMethods:[...form.querySelectorAll('input[name="method"]:checked')].map(item=>item.value)};
    if(!state.checkSession)await queueCheckPatch(full);
    else{
      const baseline=settingsDialog.checkSettingsBaseline||{},patch={};
      for(const key of ["retryBudget","endpoints","dataClasses","allowedMethods"])if(JSON.stringify(full[key])!==JSON.stringify(baseline[key]))patch[key]=full[key];
      for(const key of ["roleProfiles","checkerPolicies","dynamic"]){const fields={};for(const [id,entry] of Object.entries(full[key]||{})){const changes={};for(const [field,nextValue] of Object.entries(entry||{}))if(JSON.stringify(nextValue)!==JSON.stringify(baseline[key]?.[id]?.[field]))changes[field]=nextValue;if(Object.keys(changes).length)fields[id]=changes;}if(Object.keys(fields).length)patch[key]=fields;}
      if(Object.keys(patch).length){const operation=checkOperation(),id=operation.session.sessionId,save=operation.draftSave.catch(()=>{}).then(async()=>{if(settingsDialog.querySelector("[data-check-settings-form]")!==form||settingsDialog.dataset.checkOwner!==ownerAtRequest||!checkOperationVisible(operation)||state.checkSession?.sessionId!==id)throw Error("Выбрана другая проверка. Откройте её настройки.");const result=await checksApi.command({type:"update-check-settings",sessionId:id,commandId:crypto.randomUUID(),expectedSettingsRevision:settingsDialog.checkSettingsRevision,patch},operation.binding);if(checkOperationVisible(operation)&&state.checkSession?.sessionId===id){state.checkSession=result;renderChecks();}});await trackCheckDraftSave(operation.root,save);}
    }
    if(settingsDialog.querySelector("[data-check-settings-form]")!==form||settingsDialog.dataset.checkOwner!==ownerAtRequest||checkOwner()!==ownerAtRequest||!settingsDialog.open)return;
    if(JSON.stringify(valuesAtRequest)!==JSON.stringify([...form.querySelectorAll("input,select,textarea")].map(el=>[el.value,el.checked]))){
      settingsDialog.checkSettingsBaseline=structuredClone(checkInput());
      settingsDialog.checkSettingsRevision=state.checkSession?.revision??null;
      showCheckSettingsMessage(form,"Сохранено. В форме есть новые несохранённые изменения.","checks.settings.savedNewEdits");
      return;
    }
    settingsDialog.close();
  }
  function localizeCheckMethodFields(scope){
    for(const node of scope.querySelectorAll("[data-check-method-copy]")){
      workflowBind(node,"checks.methodForm."+node.dataset.checkMethodCopy);
    }
    for(const node of scope.querySelectorAll("[data-check-method-aria]")){
      workflowBind(node,"checks.methodForm."+node.dataset.checkMethodAria,{attribute:"aria-label"});
    }
  }
  function openCheckerCopyDialog(checkerId){
    const checker=(state.checkOverview?.checkers||[]).find(item=>item.checkerId===checkerId);
    if(!checker)return;
    state.pendingCheckerId=checkerId;
    state.checkerCopyOperation={...checkOperation(),checkerId,checker:structuredClone(checker)};
    const caption=(key,text)=>`<span data-check-method-copy="copy.${key}">${text}</span>`;
    const i18n=window.CanvasI18n;
    const name=i18n?.getState().applied?i18n.t("checks.methodForm.copy.name",{title:checker.title}):`${checker.title} · копия`;
    dialog.innerHTML=`<form method="dialog" data-checker-copy-form><header><div>
      <h2>${caption("heading","Настраиваемая копия checker")}</h2>
      <small>${caption("description","Исходная и уже запущенные сессии останутся неизменными.")}</small>
      </div><button value="cancel" formnovalidate data-check-method-aria="copy.close" aria-label="Закрыть">×</button></header>
      <label>${caption("title","Название")}<input name="checkerTitle" value="${esc(name)}" maxlength="200" required></label>
      <label>${caption("details","Описание")}<textarea name="checkerDescription" rows="4">${esc(checker.description||"")}</textarea></label>
      ${window.ProjectCheckMethodFields.checkerMarkup(checker.criteria||[])}
      ${checker.visualReviewTemplate?`<label>${caption("visualJson","Визуальный шаблон (JSON)")}<textarea name="checkerVisual" rows="10">${esc(JSON.stringify(checker.visualReviewTemplate,null,2))}</textarea></label>`:""}
      <p data-checker-copy-error class="project-mode-error" role="alert" hidden></p>
      <footer><button value="cancel" formnovalidate>${caption("cancel","Отмена")}</button>
      <button value="checker-copy" class="primary">${caption("save","Сохранить новую версию-копию")}</button></footer></form>`;
    localizeCheckMethodFields(dialog);
    dialog.showModal();
  }
  async function copyChecker(form,submit){
    const operation=state.checkerCopyOperation;
    if(!operation||!checkOperationVisible(operation)||submit.disabled)return;
    const notice=form.querySelector("[data-checker-copy-error]");
    const data=new FormData(form);
    notice.hidden=true;
    submit.disabled=true;
    let saved=false;
    try{
      let criteria,visualReviewTemplate;
      try{
        criteria=window.ProjectCheckMethodFields.readChecker(form,operation.checker.criteria||[]);
        const visualText=String(data.get("checkerVisual")||"").trim();
        visualReviewTemplate=visualText?JSON.parse(visualText):undefined;
      }catch(error){
        if(error instanceof SyntaxError)throw workspaceError("checks.methodForm.copy.invalidJson",error.message);
        throw error;
      }
      if(!Array.isArray(criteria)||!criteria.length){
        throw workspaceError("checks.methodForm.copy.criteriaRequired","Checker должен содержать хотя бы один критерий.");
      }
      await checksApi.command({type:"copy-checker",sessionId:"",commandId:crypto.randomUUID(),
        checkerId:operation.checkerId,title:String(data.get("checkerTitle")||"").trim(),
        description:String(data.get("checkerDescription")||"").trim(),criteria,visualReviewTemplate},operation.binding);
      saved=true;
    }catch(error){
      if(checkOperationVisible(operation)&&dialog.open&&form.isConnected){
        notice.title=String(error?.message||error);
        notice.textContent=notice.title;
        workflowBind(notice,error?.[workspaceErrorCaption]||
          (error?.methodCaption?"checks.methodForm."+error.methodCaption:"checks.methodForm.copy.saveError"));
        notice.hidden=false;
      }
    }finally{
      if(form.isConnected)submit.disabled=false;
    }
    if(!saved||!checkOperationVisible(operation))return;
    if(dialog.open&&form.isConnected)dialog.close("saved");
    state.pendingCheckerId=null;
    await loadChecks({sessionId:state.checkSession?.sessionId});
  }
  dialog.addEventListener("submit",event=>{
    const form=event.target;
    if(!form.matches("[data-checker-copy-form]")||event.submitter?.value!=="checker-copy")return;
    event.preventDefault();
    void copyChecker(form,event.submitter).catch(showCheckError);
  });
  function openCheckDialog(){void prepareOtherCheck(state.pendingCheckScope).catch(showCheckError);}
  left.addEventListener("click",event=>{if(state.kind==="project-checks"&&event.target.closest("[data-check-settings]"))void openCheckSettings().catch(showCheckError);});
  dialog.addEventListener("click",event=>{
    if(event.target.closest("[data-simple-checker-add]")){
      const list=dialog.querySelector("[data-simple-checker-list]");
      list?.insertAdjacentHTML("beforeend",window.ProjectCheckMethodFields.checkerRow());
      if(list)localizeCheckMethodFields(list);
    }
    if(event.target.closest("[data-simple-checker-remove]"))event.target.closest("[data-simple-checker-row]")?.remove();
  });
  async function handleCheckAction(action,event){
    const operation=checkOperation(),session=operation.session,key=operation.root+":"+session?.sessionId;if(!session||checkActionPending.has(key))return;checkActionPending.add(key);
    right.querySelector("[data-check-method-validation]")?.remove();
    const checkCommand=async(type,extra={})=>{const value=await executeCheckCommand(session.sessionId,type,extra,operation);if(value?.sessionId===session.sessionId)operation.session=value;return value;};
    try{
      if(action==="review-scope")await checkCommand("review-scope",{paths:[...right.querySelectorAll("[data-scope-path]:checked")].map(input=>input.dataset.scopePath)});
      else if(action==="review-plan"){
        const originals=new Map((session.criteriaPlan?.criteria||[]).map(item=>[`${item.checkerId}::${item.criterionId}`,item])),criteria=[],dynamicMethods=[];
        for(const root of right.querySelectorAll("[data-check-criterion]")){const original=originals.get(root.dataset.checkCriterion);if(!original)continue;const included=root.querySelector("[data-criterion-include]")?.checked!==false,passCondition=String(root.querySelector("[data-criterion-pass-condition]")?.value||original.passCondition).trim(),specification=original.specification?window.ProjectCheckMethodFields.read(root,original.specification):null,item={...original,passCondition,state:included?"included":"excluded",specification:included?specification:null};criteria.push(item);if(included&&specification)dynamicMethods.push(specification);}
        await checkCommand("review-plan",{plan:{criteria,dynamicMethods}});
      }
      else if(action==="grant-dynamic"){const methods=session.dynamicPlan?.methods||[];await checkCommand("grant",{grantType:"dynamic-execution",capabilities:[...new Set(methods.map(item=>item.method))],endpoints:[...new Set(methods.flatMap(item=>item.endpoints||[]))],dataClasses:[...new Set(methods.map(item=>item.dataClass).filter(Boolean))],sideEffects:[...new Set(methods.flatMap(item=>item.sideEffects||[]))]});}
      else if(action==="grant-quick"){
        const granted=await checkCommand("grant",{grantType:"quick-write",capabilities:["quick-write"],dataClasses:session.setup?.dataClasses||[]});
        const grant=granted?.grants?.at(-1);if(grant)await checkCommand("apply-quick-mutations",{grantId:grant.grantId});
      }else if(action==="begin-analysis")await checkCommand("begin-fix-analysis");
      else if(action==="finish-analysis")await checkCommand("finish-fix-analysis");
      else if(action==="return-analysis")await checkCommand("return-to-fix-analysis");
      else if(action==="review-edited-fix-plan"){
        const steps=[...right.querySelectorAll("[data-fix-step]")].filter(root=>root.querySelector("[data-step-include]")?.checked).sort((a,b)=>Number(a.querySelector("[data-step-order]")?.value||0)-Number(b.querySelector("[data-step-order]")?.value||0)).map(root=>{const original=(session.implementationPlan?.steps||[]).find(item=>item.stepId===root.dataset.fixStep);return {...original,title:root.querySelector("[data-step-title]")?.value||original.title,description:root.querySelector("[data-step-description]")?.value??original.description,writeSet:lines(root.querySelector("[data-step-write-set]")?.value)};});
        const reviewed=await checkCommand("review-fix-plan",{steps});if(Number(reviewed?.fixSpecificationVersion||0)!==1)await checkCommand("prepare-campaign");
      }
      else if(action==="prepare-campaign")await checkCommand("prepare-campaign");
      else if(action==="start-campaign"){
        const granted=await checkCommand("grant",{grantType:"fix-campaign",planHash:session.fixPlan?.hash,capabilities:["fix-campaign"],dataClasses:session.setup?.dataClasses||[]});
        const grant=granted?.grants?.at(-1);if(grant)await checkCommand("start-campaign",{grantId:grant.grantId});
      }else if(action==="final-recheck")await checkCommand("final-recheck");
      else if(action==="retry-step-checks")await checkCommand("run-campaign-step",{stepId:event.target.closest("[data-step-id]")?.dataset.stepId,retryChecksOnly:true});
      else if(action==="start-project-fix")await checkCommand("start-project-fix");
      else if(action==="transition-structured")await checkCommand("transition-to-structured");
      else if(action==="pin-report")await checkCommand("pin-report",{pinned:!session.report?.pinned});
      else if(action==="approve-scope-delta")await checkCommand("approve-quick-scope-delta",{paths:[...right.querySelectorAll("[data-quick-delta-path]:checked")].map(input=>input.dataset.quickDeltaPath)});
      else if(action==="accept-canvas-scope-delta")await checkCommand("accept-canvas-scope-delta");
      else if(action==="rollback-quick")await checkCommand("rollback-quick-pass");
      else if(action==="retry-recovery")await checkCommand("resolve-recovery",{action:"retry"});
      else if(action==="keep-recovery")await checkCommand("resolve-recovery",{action:"attention"});
      else if(action==="retry-fix-specifications")await checkCommand("retry-fix-specifications",{setId:session.fixSpecificationSet?.setId});
      else if(action==="restore-baseline"){
        await checkCommand("restore-baseline",{confirmed:true});
      }else if(action==="export-report"){
        const exported=await rawCheckCommand("export-report",{},operation),blob=new Blob([exported.json],{type:"application/json"}),url=URL.createObjectURL(blob),link=document.createElement("a");link.href=url;link.download=`project-check-${session.sessionId}.json`;link.click();URL.revokeObjectURL(url);if(checkOperationVisible(operation))await loadChecks({sessionId:session.sessionId,findingId:state.selectedFindingId});
      }else if(action==="delete-evidence-now")await checkCommand("delete-evidence-now");
      else if(action==="cancel-session"){const result=await rawCheckCommand("cancel-session",{confirmed:true},operation);if(!checkOperationVisible(operation))return;if(result?.cancelled){state.checkSession=null;state.selectedFindingId=null;await loadChecks({});}else if(result?.sessionId){state.checkSession=result;await loadChecks({sessionId:result.sessionId});}}
      const step=event.target.closest("[data-run-check-step]")?.dataset.runCheckStep;if(step)await checkCommand("run-campaign-step",{stepId:step});
      const groupId=event.target.closest("[data-record-decision]")?.dataset.recordDecision;if(groupId){const root=event.target.closest("[data-analysis-group]"),optionId=root?.querySelector(`input[name="decision-${CSS.escape(groupId)}"]:checked`)?.value||null,text=root?.querySelector(`[data-decision-text="${CSS.escape(groupId)}"]`)?.value||"",questionIds=(session.fixAnalysis?.questions||[]).filter(item=>item.groupId===groupId).map(item=>item.questionId);await checkCommand("record-decision",{groupId,optionId,text,questionIds});}
    }catch(error){
      if(checkOperationVisible(operation)){
        const owner=action==="review-plan"&&right.querySelector("[data-project-check-action=\"review-plan\"]")?.closest(".project-check-action-card");
        if(owner&&error?.methodCaption){
          const message=document.createElement("p");
          message.className="project-mode-error";
          message.dataset.checkMethodValidation="";
          message.setAttribute("role","alert");
          message.title=error.message;
          message.textContent=error.message;
          owner.querySelector(".project-check-criteria").before(message);
          workflowBind(message,"checks.methodForm."+error.methodCaption,{args:error.methodCaptionArgs});
        }else right.insertAdjacentHTML("afterbegin",`<div class="project-mode-error">${esc(error?.message||error)}</div>`);
      }
    }finally{checkActionPending.delete(key);}
  }
  async function performWorkflowAction(action){
    if(!action)return;
    if(action==="transfer"){
      let preview=state.detail?.launchPreview;
      if(preview?.kind==="idea-implementation-handoff"){
        const targetSession=state.projectSession?.projectCenterSessionId,targetTask=state.detail?.task?.taskId;
        if(state.busy||!preview.canStart)return;state.busy=true;renderWorkflow();
        try{
          await quickSettingsSave;
          if(state.projectSession?.projectCenterSessionId!==targetSession||state.detail?.task?.taskId!==targetTask)throw workspaceError("workflow.view.transfer.startOwnerChanged","Выбор задачи изменился. Запустите нужную задачу из её капсулы.");
          preview=state.detail?.launchPreview;
          if(preview?.kind!=="idea-implementation-handoff"||!preview.canStart)throw workspaceError("workflow.view.transfer.routeChanged",preview?.errorMessage||"Маршрут запуска изменился. Обновите задачу и повторите запуск.");
          await workflowCommand("TRANSFER_TO_WORK",{route:"PROJECT",preview:{taskGeneration:preview.taskGeneration,taskRevision:preview.taskRevision,attachmentSetRevision:preview.attachmentSetRevision,projectSettingsRevision:preview.projectSettingsRevision}});
        }finally{state.busy=false;if(state.detail)renderWorkflow();}
        return;
      }
      openTransferDialog();return;
    }
    if(action==="CREATE_VARIANT"){
      const run=state.detail?.run;if(!run)return;const result=await workflowCommand("CREATE_VARIANT",{parentBaselineRevision:run.candidateRevision??run.baselineRevision});if(result?.projectId)await window.desktopAPI?.tasks?.openCenter?.({mode:"projects",projectId:result.projectId});return;
    }
    await workflowCommand(action);
  }

  async function activate(kind,route={},prepared=null){if(!["project-workflow","project-checks"].includes(kind))return false;if(state.kind&&state.kind!==kind)await close();showRoots(kind);try{if(prepared)applyPrepared(prepared,route);else if(kind==="project-workflow")await loadWorkflow(route);else await loadChecks(route);if(kind==="project-checks"&&route.createDraft){state.pendingCheckScope={scopeKind:route.scopeKind==="selection"?"selection":"whole-project",capsuleIds:Array.isArray(route.capsuleIds)?route.capsuleIds:[],groupIds:Array.isArray(route.groupIds)?route.groupIds:[]};openCheckDialog();}return true;}catch(error){left.innerHTML=`<div class="project-mode-empty">${esc(error?.message||error)}</div>`;right.innerHTML="";canvas.innerHTML="";window.SharedChatView?.loading(chat,{kind,message:"Данные чата временно недоступны.",pending:true});return false;}}
  async function refreshTaskOverview(){
    const session=state.projectSession;if(!session||!workflowVisible()){workflowHiddenDirty=true;return;}
    const owner=viewOwner,binding=viewBinding;
    if(overviewReading?.owner===owner){overviewDirty=true;return;}
    const reading={owner};overviewReading=reading;
    const current=()=>viewOwner===owner&&viewBinding===binding&&state.projectSession?.projectCenterSessionId===session.projectCenterSessionId&&workflowVisible();
    try{
      for(let pass=0;pass<2;pass++){
        overviewDirty=false;
        const [overview,trash]=await Promise.all([projectApi.overview(session.projectCenterSessionId,{screen:true}),trashOpen?projectApi.trash(session.projectCenterSessionId):Promise.resolve(null)]);
        if(!current())return;
        state.workflowReadError=null;state.overview=overview;if(trash)trashTasks=trash.tasks||[];renderCapsulesOnly();if(trash)renderTrashOnly();
        if(!overviewDirty)break;
      }
    }catch(error){if(current()){state.workflowReadError=String(error?.message||error);renderCapsulesOnly();renderActivityOnly();throw error;}}finally{if(overviewReading===reading){overviewReading=null;if(overviewDirty&&current())scheduleWorkflowRefresh({projectId:session.projectId,taskId:null});}}
  }
  async function refreshCurrentActivity(){
    const session=state.projectSession,taskId=state.selectedTaskId,request=state.workflowLoad;
    if(!session||!taskId)return;
    const detail=await projectApi.detail(session.projectCenterSessionId,taskId);
    if(state.kind!=="project-workflow"||state.projectSession?.projectCenterSessionId!==session.projectCenterSessionId||state.selectedTaskId!==taskId||state.workflowLoad!==request)return;
    if(state.detail?.run?.runId===detail.run?.runId&&(state.detail?.run?.stateRevision||0)>(detail.run?.stateRevision||0))return;
    state.detail=detail;renderActivityOnly();renderCompactActivityOnly();if(rightTab==="chats")void workflowWorkers.open();
  }
  async function refreshWorkflowSettings(){
    const owner=viewOwner,sid=state.projectSession?.projectCenterSessionId,taskId=state.selectedTaskId;if(!sid)return;
    const [confirmed,defaults]=await Promise.all([projectApi.settings(sid,taskId),taskId?projectApi.settings(sid):Promise.resolve(null)]);
    if(viewOwner!==owner||state.kind!=="project-workflow"||state.projectSession?.projectCenterSessionId!==sid||state.selectedTaskId!==taskId||settingsDialog.open)return;
    if(Number(confirmed.projectSettingsRevision)<Number(state.settingsConfirmed?.projectSettingsRevision))return;
    state.settingsConfirmed=confirmed;
    if(defaults&&futureSettings.owner===owner&&futureSettings.sessionId===sid&&!futureSettings.edits.length&&Number(defaults.projectSettingsRevision)>=Number(futureSettings.value?.projectSettingsRevision||0)){futureSettings.value=defaults;rebuildFutureDraft();}
    renderWorkflow();
  }
  function scheduleWorkflowRefresh(event={}){
    if(state.kind!=="project-workflow"||!state.projectSession||event.projectId&&event.projectId!==state.projectSession.projectId)return;
    overviewDirty=true;
    if(["SETTINGS_UPDATED","TASK_SETTINGS_UPDATED"].includes(event.reason))overviewNeedsSettings=true;
    const contentChanged=new Set(["RUN_WAITING","RUN_PAUSED","RUN_RESUMED","RUN_STOPPED","RUN_COMPLETED","RUN_PAUSE_REQUESTED","RUN_INTERRUPT_REQUESTED","WORK_INTERRUPTED","WORK_DONE","WORK_REVISE","WORK_CONTINUE","QUESTION_OPENED","QUESTION_ANSWERED","USER_ACCEPTANCE_OPENED","USER_ACCEPTANCE_RECORDED","USER_ACCEPTANCE_COMMENTED","DOCUMENT_SAVED","ADVISOR_MESSAGE","THINKER_MESSAGE","TRANSFER_TO_WORK"]);
    if((!event.taskId||event.taskId===state.selectedTaskId)&&(!event.reason||contentChanged.has(event.reason)))overviewNeedsDetail=true;
    if((!event.taskId||event.taskId===state.selectedTaskId)&&["WORK_QUEUED","DISPATCH_STARTED"].includes(event.reason))overviewNeedsActivity=true;
    if(!workflowVisible()){workflowHiddenDirty=true;return;}
    if(workflowRefreshTimer)return;
    const owner=viewOwner;
    workflowRefreshTimer=setTimeout(()=>{
      workflowRefreshTimer=null;
      if(viewOwner!==owner||!workflowVisible())return;
      if(state.workflowLoading||[...shellLoad?.parts?.values()||[]].some(part=>part.pending))return;
      const settingsRefresh=overviewNeedsSettings;overviewNeedsSettings=false;
      void Promise.all([refreshTaskOverview(),refreshWorkflowExecution(),settingsRefresh?refreshWorkflowSettings():null]).then(async()=>{
        if(viewOwner!==owner||!workflowVisible()||navigationTarget||state.workflowLoading)return;
        if(overviewNeedsDetail){overviewNeedsDetail=false;overviewNeedsActivity=false;await loadWorkflow({taskId:state.selectedTaskId,documentId:state.selectedDocumentId});}
        else if(overviewNeedsActivity){overviewNeedsActivity=false;await refreshCurrentActivity();}
      }).catch(error=>{if(viewOwner===owner&&workflowVisible())showUiError(error);});
    },120);
  }
  function scheduleChecksRefresh(event={}){
    if(state.kind!=="project-checks")return;
    const binding=window.desktopAPI?.workspace?.binding?.()||{};if(event.projectId&&event.projectId!==binding.projectId)return;
    void refreshCheckExecution();
    checksDirty=true;if(state.checksLoading||checksRefreshTimer)return;
    const owner=viewOwner;
    checksRefreshTimer=setTimeout(()=>{
      checksRefreshTimer=null;if(state.kind!=="project-checks"||viewOwner!==owner)return;
      if(state.checksLoading||[...shellLoad?.parts?.values()||[]].some(part=>part.pending))return;
      checksDirty=false;void loadChecks({sessionId:state.checkSession?.sessionId??null,findingId:state.selectedFindingId}).catch(error=>{if(state.kind==="project-checks"&&viewOwner===owner)showUiError(error);});
    },80);
  }
  left.addEventListener("change",event=>{
    if(state.kind!=="project-checks")return;
    const node=event.target,key=node.dataset.checkEdit,checker=node.dataset.checkChecker;if(!key&&!checker)return;event.stopImmediatePropagation();
    let patch={};
    if(checker)patch.checkerIds=[...left.querySelectorAll("[data-check-checker]:checked")].map(x=>x.dataset.checkChecker);
    else if(key==="passReviewPolicy"){void checkCommand("set-pass-review-policy",{reviewPolicy:node.checked?"required":"automatic"}).catch(showCheckError);return;}
    else if(key==="reviewPolicyDefault"&&state.checkSession&&!["draft","reviewing-check-brief"].includes(state.checkSession.phase)){void checkCommand("update-check-preferences",{reviewPolicyDefault:node.checked?"required":"automatic"}).catch(showCheckError);return;}
    else if(key==="scopeKind"&&node.value==="selection"){
      const current=checkInput();
      // Use the same canonical selection identifiers as the existing capsule entry point.
      const capsuleIds=typeof selectedNodeIds!=="undefined"?[...selectedNodeIds]:current.capsuleIds;
      const groupIds=typeof selectedGroupIds!=="undefined"?[...selectedGroupIds]:current.groupIds;
      patch={scopeKind:"selection",capsuleIds,groupIds};
    }else patch[key]=key==="reviewPolicyDefault"?(node.checked?"required":"automatic"):node.type==="checkbox"?node.checked:node.type==="number"?Number(node.value):["attachments","exclusions","protectedPaths"].includes(key)?lines(node.value):node.value;
    void queueCheckPatch(patch).catch(showCheckError);
  },true);
  for(const pane of [left,right])pane.addEventListener("toggle",event=>{
    const node=event.target;if(!node.matches("details[data-check-disclosure]")||!node.isConnected)return;
    checkDisclosures.set(node.dataset.checkDisclosure,node.open);
    try{localStorage.setItem("vsc-check-group:"+node.dataset.checkDisclosure,String(node.open));}catch(_){}
  },true);
  left.addEventListener("click",event=>{
    if(state.kind==="project-checks"&&((event.target.closest('[data-sidebar-tab="new"]')&&state.checkSession)||event.target.closest("[data-check-prepare]"))){event.preventDefault();event.stopImmediatePropagation();void prepareOtherCheck().catch(showCheckError);return;}
    const command=event.target.closest("[data-check-ui-command]")?.dataset.checkUiCommand;
    if(command){event.stopImmediatePropagation();void performCheckControl(command);}
    if(event.target.closest("[data-check-open-chat]"))expandProjectChat();
  },true);
  for(const pane of [left,right])pane.addEventListener("toggle",event=>{
    const node=event.target;if(!node.isConnected||state.kind!=="project-workflow")return;
    if(node.matches("[data-project-task-group]")){
      capsulesOpen=node.open;
      try{localStorage.setItem(`vsc-project-task-group:${state.projectSession?.projectId}`,String(node.open));}catch(_){}
    }else if(node.matches("[data-project-activity]")){
      activityOpen=node.open;
      try{localStorage.setItem(`vsc-project-activity-open:${state.projectSession?.projectId}`,String(node.open));}catch(_){}
    }else if(node.matches("[data-project-capsule-details]")){
      const key=capsuleKey(state.projectSession?.projectId,node.dataset.projectCapsuleDetails);
      if(node.open)capsuleExpanded.add(key);else capsuleExpanded.delete(key);
      try{localStorage.setItem(`vsc-project-capsule-open:${key}`,String(node.open));}catch(_){}
    }
  },true);
  for(const pane of [left,right])pane.addEventListener("click",event=>{
    const trashToggle=event.target.closest("[data-project-trash-toggle]");
    if(trashToggle&&state.kind==="project-workflow"){
      event.preventDefault();event.stopImmediatePropagation();
      if(trashOpen){trashOpen=false;trashTasks=[];renderTrashOnly();}
      else{const owner=state.projectSession?.projectCenterSessionId;void projectApi.trash(owner).then(result=>{if(state.projectSession?.projectCenterSessionId!==owner)return;trashTasks=result.tasks||[];trashOpen=true;renderTrashOnly();}).catch(showUiError);}
      return;
    }
    const restore=event.target.closest("[data-project-trash-restore]");
    if(restore&&state.kind==="project-workflow"){event.preventDefault();event.stopImmediatePropagation();void restoreTrashTask(restore.dataset.projectTrashRestore);return;}
    const openTrash=event.target.closest("[data-project-trash-open]");
    if(openTrash&&state.kind==="project-workflow"){event.preventDefault();event.stopImmediatePropagation();void loadWorkflow({taskId:openTrash.dataset.projectTrashOpen});return;}
    const button=event.target.closest("[data-project-capsule-action]");
    if(!button||state.kind!=="project-workflow")return;
    event.preventDefault();event.stopImmediatePropagation();
    const taskId=button.dataset.projectCapsuleTask,action=button.dataset.projectCapsuleAction;
    if(action==="go"){
      if(taskId===state.selectedTaskId)return;
      rememberDocumentDraft();state.editingDocumentId=null;navigationTarget=taskId;renderCapsulesOnly();
      void loadWorkflow({taskId}).catch(showUiError).finally(()=>{if(navigationTarget===taskId)navigationTarget=null;if(overviewNeedsDetail)scheduleWorkflowRefresh({projectId:state.projectSession?.projectId,taskId});});
    }else if(action==="stop")void capsuleCommand(taskId,"STOP_RUN");
    else if(action==="pause")void capsuleCommand(taskId,"PAUSE_RUN");
    else if(action==="delete")void capsuleCommand(taskId,"DELETE_TASK");
    else if(action==="primary"&&button.dataset.projectCapsuleCommand)void capsuleCommand(taskId,button.dataset.projectCapsuleCommand);
  },true);
  right.addEventListener("click",event=>{
    if(state.kind!=="project-checks")return;
    const id=event.target.closest("[data-project-check-session]")?.dataset.projectCheckSession;
    if(id){event.stopImmediatePropagation();void loadChecks({sessionId:id}).catch(showCheckError);}
    if(event.target.closest("[data-check-prepare]")){event.stopImmediatePropagation();void prepareOtherCheck().catch(showCheckError);}
  },true);

  right.addEventListener("click",event=>{const save=event.target.closest?.("[data-save-finding-group]"),merge=event.target.closest?.("[data-merge-finding-groups]"),split=event.target.closest?.("[data-split-finding-group]");if(!save&&!merge&&!split)return;event.preventDefault();event.stopImmediatePropagation();if(save){const root=save.closest("[data-finding-review-group]");void checkCommand("set-finding-group-disposition",{groupId:save.dataset.saveFindingGroup,disposition:root.querySelector("[data-group-disposition]").value,reason:root.querySelector("[data-group-reason]").value.trim()}).catch(error=>showUiError(error?.message,"findingGroupDecisionSave","Решение группы не сохранено."));return;}if(merge){const groupIds=[...right.querySelectorAll("[data-review-group-select]:checked")].map(item=>item.value);if(groupIds.length<2){showUiError("Отметьте хотя бы две группы.");return;}void checkCommand("merge-finding-groups",{groupIds,reason:"Объединено пользователем"}).catch(error=>showUiError(error?.message,"findingGroupsMerge","Группы не объединены."));return;}const root=split.closest("[data-finding-review-group]"),all=[...root.querySelectorAll("[data-review-finding-select]")].map(item=>item.value),selected=[...root.querySelectorAll("[data-review-finding-select]:checked")].map(item=>item.value),rest=all.filter(id=>!selected.includes(id));if(!selected.length||!rest.length){showUiError("Отметьте часть находок, которую нужно отделить.");return;}void checkCommand("split-finding-group",{groupId:split.dataset.splitFindingGroup,partitions:[selected,rest]}).catch(error=>showUiError(error?.message,"findingGroupSplit","Группа не разделена."));},true);
  function observeWorkflowReplyEvent(event){
    if(event?.reason!=='LOCAL_REPLY_QUEUED'||!event.conversation)return false;
    const {channel,clientRequestId,sessionId}=event.conversation,key=[event.projectId,event.taskId,channel].join(':'),pending=chatPending.get(key);
    if(!pending||pending.clientRequestId!==clientRequestId||pending.sessionId!==sessionId)return true;
    pending.nativeReady=true;if(currentComposerKey()===key)syncComposerState();return true;
  }
  async function localReplyFailureMessage(error,pending){
    if(pending?.stopCompletion){
      const receipt=await pending.stopCompletion;
      if(receipt?.clientRequestId===pending.clientRequestId&&receipt.channel===pending.channel&&['STOPPED','COMPLETED'].includes(receipt.state))return null;
      return workspaceError("workflow.view.error.replyStopUnconfirmed","Остановка ответа пока не подтверждена. Другие задачи не затронуты.");
    }
    return error?.message?error:workspaceError('workflow.view.error.replyNotSent','Сообщение не отправлено.');
  }
  chat.addEventListener("click",event=>{
    if(!event.target.closest("[data-project-local-stop]"))return;event.preventDefault();
    const key=currentComposerKey(),pending=chatPending.get(key);if(!pending||pending.stopping||!pending.nativeReady)return;
    pending.stopCommandId ||= crypto.randomUUID();pending.stopping=true;syncComposerState();
    const request={commandId:pending.stopCommandId,clientRequestId:pending.clientRequestId,channel:pending.channel,expectedTaskRevision:pending.expectedTaskRevision,expectedLifecycleRevision:pending.expectedLifecycleRevision};
    pending.stopCompletion=projectApi.stopReply(pending.sessionId,pending.taskId,request).then(receipt=>{pending.stopReceipt=receipt;return receipt;}).catch(error=>{pending.stopError=error;return null;}).finally(()=>{pending.stopping=false;if(currentComposerKey()===key)syncComposerState();});
  });
  chat.addEventListener("submit",event=>{
    const form=event.target.closest?.("[data-check-chat-form]");if(!form||state.kind!=="project-checks"||(state.checkSession&&!["draft","reviewing-check-brief","reviewing-findings"].includes(state.checkSession.phase)))return;
    event.preventDefault();event.stopImmediatePropagation();
    const operation=checkOperation(),message=String(new FormData(form).get("message")||"").trim(),owner=checkOwner(),root=operation.root;
    if(!message||checkPendingMessages.has(owner)||checkPendingActions.has(owner))return;
    checkPendingMessages.add(owner);let targetId;
    form.querySelector("textarea").value="";checkComposerDrafts.set(owner,"");
    void ensureCheckSession(operation).then(session=>{
      targetId=session.sessionId;checkPendingMessages.add(root+":"+targetId);checkComposerDrafts.set(root+":"+targetId,"");
      if(checkOperationVisible(operation))renderChecks();
      return executeCheckCommand(targetId,"send-check-advisor-message",{message},operation);
    }).catch(error=>{checkComposerDrafts.set(targetId?root+":"+targetId:owner,message);if(checkOperationVisible(operation))state.checkUiError=error?.message||String(error);}).finally(()=>{
      checkPendingMessages.delete(owner);if(targetId)checkPendingMessages.delete(root+":"+targetId);
      if(checkOperationVisible(operation)){renderChecks();if(state.checkUiError){showCheckError(state.checkUiError);state.checkUiError=null;}}
    });
  },true); left.addEventListener("toggle",event=>{if(event.target.matches("[data-project-quick-disclosure]")&&event.target.isConnected){try{localStorage.setItem("vsc-project-workflow-quick-open",String(event.target.open));}catch(_){}}if(event.target.matches("[data-check-quick-disclosure]")&&event.target.isConnected){try{localStorage.setItem("vsc-project-checks-quick-open",String(event.target.open));}catch(_){}}},true);
  right.addEventListener("input",event=>{if(event.target.matches("[data-project-mode-search]")){state.query=event.target.value;renderWorkflow();}});
  for(const pane of [left,right])pane.addEventListener("change",event=>{if(event.target.matches("[data-project-quick-setting],[data-project-quick-check],[data-project-transfer-route]")&&!workflowFieldCurrent(event.target))return;if(event.target.matches("[data-project-document-area]")){state.documentArea=event.target.value;renderWorkflow();}if(event.target.matches("[data-project-transfer-route]")){if(event.target.closest('[data-workflow-settings-scope="future"]'))workflowNewDraft().route=event.target.value;else{state.nextTransferRoute=event.target.value;persist();}renderWorkflow();}if(event.target.matches("[data-project-quick-setting]")){const raw=event.target.value,value=event.target.type==="checkbox"?event.target.checked:event.target.type==="number"?Number(raw):["true","false"].includes(raw)?raw==="true":raw;void (event.target.closest('[data-workflow-settings-scope="future"]')?queueFutureSettings:queueQuickProjectSettings)({[event.target.dataset.projectQuickSetting]:value}).catch(error=>showUiError(error?.message,"quickModeSave","Быстрый режим не сохранён."));}if(event.target.matches("[data-project-quick-check]")){const future=Boolean(event.target.closest('[data-workflow-settings-scope="future"]')),check=event.target.dataset.projectQuickCheck,checked=event.target.checked;void (future?queueFutureSettings:queueQuickProjectSettings)(current=>{const checks=new Set(current?.enabledFinalChecks||[]);checked?checks.add(check):checks.delete(check);checks.add("FUNCTIONAL");return {enabledFinalChecks:["SPEC","UI_QUALITY","SAFETY","PERFORMANCE","FUNCTIONAL"].filter(item=>checks.has(item))};}).catch(error=>showUiError(error?.message,"checkDirectionsSave","Направления проверок не сохранены."));}if(event.target.matches("[data-project-checker-file]")){const operation=checkOperation(),file=event.target.files?.[0];if(file)void file.text().then(content=>checksApi.command({type:"import-checker",sessionId:"",commandId:crypto.randomUUID(),name:file.name,extension:file.name.slice(file.name.lastIndexOf(".")),content},operation.binding)).then(()=>checkOperationVisible(operation)?loadChecks({sessionId:operation.session?.sessionId}):null).catch(error=>{if(checkOperationVisible(operation))showUiError(error?.message,"checkerImport","Checker не импортирован.");});event.target.value="";}});
  left.addEventListener("click",event=>{if(event.target.closest("[data-project-new-task]")){void createWorkflowTask();return;}const checkQuick=event.target.closest("[data-check-quick-disclosure]>summary");if(checkQuick){event.preventDefault();const details=checkQuick.parentElement;details.open=!details.open;try{localStorage.setItem("vsc-project-checks-quick-open",String(details.open));}catch(_){}return;}const quickSummary=event.target.closest("[data-project-quick-disclosure]>summary");if(quickSummary){event.preventDefault();const details=quickSummary.parentElement;details.open=!details.open;try{localStorage.setItem("vsc-project-workflow-quick-open",String(details.open));}catch(_){}return;}const doc=event.target.closest("[data-project-document]")?.dataset.projectDocument,check=event.target.closest("[data-project-check-session]")?.dataset.projectCheckSession,copy=event.target.closest("[data-copy-project-checker]")?.dataset.copyProjectChecker,profile=event.target.closest("[data-project-quick-profile]")?.dataset.projectQuickProfile;if(doc){state.selectedDocumentId=doc;persist();renderWorkflow();}if(check)void loadChecks({sessionId:check});if(copy)openCheckerCopyDialog(copy);if(profile)void (event.target.closest('[data-workflow-settings-scope="future"]')?queueFutureSettings:queueQuickProjectSettings)({workflowProfile:profile}).catch(error=>showUiError(error?.message,"profileSave","Профиль не сохранён."));if(event.target.closest("[data-project-model-settings]"))void openProjectSettings("models",()=>true,Boolean(event.target.closest('[data-workflow-settings-scope="future"]'))).catch(error=>showUiError(error?.message,"settingsUnavailable","Настройки недоступны."));const instructionTab=event.target.closest("[data-project-instruction-settings]")?.dataset.projectInstructionSettings;if(instructionTab)void openProjectSettings(instructionTab,()=>true,Boolean(event.target.closest('[data-workflow-settings-scope="future"]'))).catch(error=>showUiError(error?.message,"settingsUnavailable","Настройки недоступны."));if(event.target.closest("[data-check-settings]"))void openCheckSettings().catch(showCheckError);if(event.target.closest("[data-project-settings]"))void openProjectSettings("models",()=>true,host.app.dataset.workflowDraftView==="true").catch(error=>showUiError(error?.message,"settingsUnavailable","Настройки недоступны."));if(event.target.closest("[data-new-project-check]")){state.pendingCheckScope={scopeKind:"whole-project",capsuleIds:[],groupIds:[]};openCheckDialog();}if(event.target.closest("[data-import-project-checker]"))left.querySelector("[data-project-checker-file]")?.click();});
  right.addEventListener("change",event=>{
    if(event.target.matches("[data-journal-filter],[data-journal-density]")&&state.kind==="project-workflow"){
      const view=journalView();journalRequest++;view.loading=false;
      if(event.target.matches("[data-journal-filter]")){view.filter=event.target.value;if(view.filter==="file"&&view.density!=="all"){view.density="all";right.querySelector("[data-journal-density]").value="all";}}
      else{view.density=event.target.value;if(view.filter==="file"&&view.density!=="all"){view.filter="all";right.querySelector("[data-journal-filter]").value="all";}}
      view.items=[];view.cursor=null;view.loaded=false;view.truncated=false;view.scroll=0;void loadJournalPage();
    }
    if(event.target.matches("[data-check-filter]")){state.checkFilters[event.target.dataset.checkFilter]=event.target.value;renderChecks();}
  });
  right.addEventListener("click",event=>{
    const tab=event.target.closest("[data-project-right-tab]");
    if(tab&&state.kind==="project-workflow"){
      event.preventDefault();event.stopImmediatePropagation();
      const current=right.querySelector("[data-journal-scroll]");if(current)journalView().scroll=current.scrollTop;
      rightTab=["history","documents","chats"].includes(tab.dataset.projectRightTab)?tab.dataset.projectRightTab:"tasks";
      right.querySelectorAll("[data-right-page]").forEach(page=>page.hidden=page.dataset.rightPage!==rightTab);
      right.querySelectorAll("[data-project-right-tab]").forEach(button=>button.setAttribute("aria-selected",String(button.dataset.projectRightTab===rightTab)));
      if(rightTab==="chats")void workflowWorkers.open();else workflowWorkers.close();
      if(rightTab==="history"){const view=journalView();if(!view.loaded)void loadJournalPage();else if(view.unread)void loadJournalPage();}
      return;
    }
    if(event.target.closest("[data-journal-more]")){event.preventDefault();event.stopImmediatePropagation();void loadJournalPage({more:true});return;}
    if(event.target.closest("[data-journal-newer]")){event.preventDefault();event.stopImmediatePropagation();void loadJournalPage();return;}
    const button=event.target.closest("[data-journal-file]");if(!button)return;
    event.preventDefault();event.stopImmediatePropagation();
    const session=state.projectSession?.projectCenterSessionId,taskId=state.selectedTaskId,entryId=button.closest("[data-journal-entry]")?.dataset.journalEntry,relativePath=button.dataset.journalPath,versionId=button.dataset.journalFile==="version"?button.dataset.journalVersion:null;
    if(!session||!taskId)return;
    const owner=viewOwner;
    const valid=()=>workflowVisible()&&viewOwner===owner&&state.projectSession?.projectCenterSessionId===session&&state.selectedTaskId===taskId;
    void openJournalFile(relativePath,versionId,valid,()=>projectApi.journalFile(session,taskId,{entryId,relativePath,versionId}));
  },true);
  async function openJournalFile(relativePath,versionId,valid,read){
    if(!valid())return;
    const request=++journalPreviewRequest;
    try {
      const result=await read();
      if(request!==journalPreviewRequest||!valid())return;
      const version=versionId?"saved":"current";
      const fallback=versionId?"сохранённая версия":"текущий файл";
      journalDialog.innerHTML=`<div class="project-journal-preview-head"><strong>${esc(relativePath)} · <span data-journal-version-label>${fallback}</span></strong><button type="button" data-journal-close>Закрыть</button></div><pre>${esc(result.content??result.text??"")}</pre>`;
      const i18n=window.CanvasI18n;
      i18n?.bind(journalDialog.querySelector("[data-journal-version-label]"),"workflow.journal.file."+version);
      i18n?.bind(journalDialog.querySelector("[data-journal-close]"),"action.close");
      if(!journalDialog.open)journalDialog.showModal();
    } catch(error) {
      if(request===journalPreviewRequest&&valid()){
        showUiError(workspaceError("workflow.journal.file.unavailable",String(error?.message||error)));
      }
    }
  }
  journalDialog.addEventListener("click",event=>{if(event.target.closest("[data-journal-close]"))journalDialog.close();});
  right.addEventListener("click",event=>{const button=event.target.closest?.("[data-propose-finding-fix]");if(!button)return;event.preventDefault();event.stopImmediatePropagation();void checkCommand("propose-finding-fix",{findingId:button.dataset.proposeFindingFix}).then(expandProjectChat).catch(error=>showUiError(error?.message,"fixProposalCreate","Предложение исправления не создано."));},true);
  right.addEventListener("click",event=>{if(event.target.closest?.("[data-project-finding]")&&!event.target.closest?.("button"))queueMicrotask(expandProjectChat);},true);
  right.addEventListener("input",event=>{const form=event.target.closest?.("[data-user-acceptance-comment]");if(form)acceptanceDrafts.set(acceptanceDraftKey(form.dataset.projectId,form.dataset.taskId,form.dataset.acceptanceId),form.elements.comment.value);});
  right.addEventListener("submit",event=>{const acceptanceForm=event.target.closest("[data-user-acceptance-comment]");if(acceptanceForm){event.preventDefault();const active=state.detail?.run?.userAcceptance?.active,key=acceptanceDraftKey(state.projectSession?.projectId,state.selectedTaskId,active?.acceptanceId),comment=String(new FormData(acceptanceForm).get("comment")||acceptanceDrafts.get(key)||"").trim();if(!active||acceptanceForm.dataset.acceptanceId!==active.acceptanceId)return;if(!comment){showUiError(null,"acceptanceCommentRequired","Напишите замечание перед отправкой.");return;}void workflowCommand("COMMENT_USER_ACCEPTANCE",{acceptanceId:active.acceptanceId,comment}).then(()=>acceptanceDrafts.delete(key)).catch(error=>showUiError(error?.message,"acceptanceCommentFailed","Замечание не передано."));return;}const form=event.target.closest("[data-project-answer-form]"),q=state.detail?.run?.pendingQuestion;if(!form||!q)return;event.preventDefault();const answer=String(new FormData(form).get("answer")||"").trim();if(answer)void workflowCommand("ANSWER_QUESTION",{questionId:q.questionId,questionRevision:q.questionRevision,answer});});
  right.addEventListener("click",event=>{const acceptanceAction=event.target.closest("[data-user-acceptance-action]")?.dataset.userAcceptanceAction;if(acceptanceAction){const active=state.detail?.run?.userAcceptance?.active;if(active)void workflowCommand("RESOLVE_USER_ACCEPTANCE",{acceptanceId:active.acceptanceId,action:acceptanceAction}).catch(error=>showUiError(error?.message,"acceptanceDecisionFailed","Решение не сохранено."));return;}const doc=event.target.closest("[data-project-document]")?.dataset.projectDocument,finding=event.target.closest("[data-project-finding]")?.dataset.projectFinding,action=event.target.closest("[data-project-check-action]")?.dataset.projectCheckAction,workflowAction=event.target.closest("[data-project-workflow-action]")?.dataset.projectWorkflowAction,step=event.target.closest("[data-run-check-step]"),decision=event.target.closest("[data-record-decision]"),disposition=event.target.closest("[data-finding-disposition]")?.dataset.findingDisposition,findingId=event.target.closest("[data-finding-id]")?.dataset.findingId,answerOption=event.target.closest("[data-project-answer-option]")?.dataset.projectAnswerOption,admin=event.target.closest("[data-project-admin]")?.dataset.projectAdmin,evidenceSource=event.target.closest("[data-open-evidence-source]");if(event.target.closest("[data-check-settings]")){void openCheckSettings().catch(showCheckError);return;}if(evidenceSource){void openEvidenceSource(evidenceSource.dataset.openEvidenceSource,evidenceSource.dataset.evidenceLine,evidenceSource.dataset.evidenceId).catch(error=>showUiError(error?.message,"evidenceOpenFailed","Evidence не открыто."));return;}if(event.target.closest("[data-project-open-thinker]")){state.chatChannel="thinker";persist();renderWorkflow();expandProjectChat();return;}if(doc){state.selectedDocumentId=doc;persist();renderWorkflow();}if(finding){state.selectedFindingId=finding;persist();renderChecks();const marker=(state.checkSession?.auditMap?.markers||[]).find(item=>item.findingId===finding),node=marker?.nodeId&&document.querySelector(`.code-map-node[data-code-node-id="${CSS.escape(marker.nodeId)}"],.code-map-node[data-logical-node-id="${CSS.escape(marker.nodeId)}"]`);node?.scrollIntoView?.({block:"center",inline:"center"});}if(disposition&&findingId){const reason=promptFindingComment(disposition);if(reason!==null)void checkCommand("set-finding-disposition",{findingId,disposition,reason:reason.trim(),author:"user"});return;}if(answerOption){const q=state.detail?.run?.pendingQuestion,option=q?.options?.find(item=>item.id===answerOption);if(option)void workflowCommand("ANSWER_QUESTION",{questionId:q.questionId,questionRevision:q.questionRevision,optionId:option.id,answer:option.label});}if(admin){const before=admin==="before",relative=before?state.detail?.task?.actions?.reorderBefore:state.detail?.task?.actions?.reorderAfter;if(relative)void workflowCommand("REORDER_WAITING",{[before?"beforeTaskId":"afterTaskId"]:relative.taskId,expectedWaitingOrder:state.detail.task.waitingOrder,expectedNeighborTaskRevision:relative.taskRevision,expectedNeighborRunRevision:relative.runRevision,expectedNeighborWaitingOrder:relative.waitingOrder});}if(workflowAction)void performWorkflowAction(workflowAction).catch(error=>showUiError(error?.message,"projectCommandFailed","Команда проекта не выполнена."));if(event.target.closest("[data-project-settings]"))void openProjectSettings().catch(error=>showUiError(error?.message,"settingsUnavailable","Настройки недоступны."));if(action||step||decision)void handleCheckAction(action,event);});

  let documentPan=null;
  canvas.addEventListener("pointerdown",event=>{
    if(window.CanvasUiKit?.isInteractive(event.target))return;
    if(state.kind!=="project-workflow"||event.button!==1)return;
    event.preventDefault();event.stopPropagation();
    documentPan={id:event.pointerId,x:event.clientX,y:event.clientY,left:canvas.scrollLeft,top:canvas.scrollTop};
    canvas.setPointerCapture(event.pointerId);canvas.classList.add("project-canvas-panning");
  });
  canvas.addEventListener("pointermove",event=>{if(!documentPan||event.pointerId!==documentPan.id)return;event.preventDefault();event.stopPropagation();canvas.scrollLeft=documentPan.left+documentPan.x-event.clientX;canvas.scrollTop=documentPan.top+documentPan.y-event.clientY;});
  for(const type of ["pointerup","pointercancel","lostpointercapture"])canvas.addEventListener(type,event=>{if(documentPan?.id!==event.pointerId)return;documentPan=null;canvas.classList.remove("project-canvas-panning");if(canvas.hasPointerCapture(event.pointerId))canvas.releasePointerCapture(event.pointerId);});
  canvas.addEventListener("auxclick",event=>{if(state.kind==="project-workflow"&&event.button===1){event.preventDefault();event.stopPropagation();}});
  canvas.addEventListener("wheel",event=>{if(window.CanvasUiKit?.isInteractive(event.target)){if(event.ctrlKey)event.preventDefault();return;}if(state.kind!=="project-workflow")return;event.stopPropagation();if(event.ctrlKey){event.preventDefault();setWorkflowZoom(workflowZoom*(event.deltaY<0?1.1:1/1.1),event.clientX,event.clientY);}},{passive:false});
  canvas.addEventListener("change",event=>{
    let doc;if(event.target.matches("[data-project-nav-owner]"))doc=state.documents.find(item=>documentOwner(item)===event.target.value&&!technicalDocument(item));
    if(event.target.matches("[data-project-nav-document]"))doc=state.documents.find(item=>item.documentId===event.target.value);
    if(doc)showWorkflowContextDocument(doc.documentId);
  });

  canvas.addEventListener("click",event=>{const edit=event.target.closest("[data-project-document-edit]")?.dataset.projectDocumentEdit,save=event.target.closest("[data-project-document-save]")?.dataset.projectDocumentSave,action=event.target.closest("[data-project-workflow-action]")?.dataset.projectWorkflowAction,check=event.target.closest("[data-check-command]")?.dataset.checkCommand;if(edit){state.editingDocumentId=state.editingDocumentId===edit?null:edit;state.selectedDocumentId=edit;renderWorkflow();}if(save){const doc=state.documents.find(item=>item.documentId===save),session=state.projectSession,taskId=state.detail?.task?.taskId,draftKey=documentDraftKey(session?.projectId,taskId,save),content=canvas.querySelector("[data-project-document-editor]")?.value;if(doc&&!doc.readOnly&&session&&taskId){documentDrafts.set(draftKey,{content,revision:doc.revision});void projectApi.saveDocument(session.projectCenterSessionId,taskId,{scope:doc.scope,relativePath:doc.relativePath,content,expectedRevision:doc.revision}).then(()=>{documentDrafts.delete(draftKey);if(state.projectSession?.projectCenterSessionId===session.projectCenterSessionId&&state.selectedTaskId===taskId){state.editingDocumentId=null;return loadWorkflow({taskId,documentId:save});}scheduleWorkflowRefresh({projectId:session.projectId,taskId});}).catch(error=>showUiError(error?.message,"documentSave","Документ не сохранён."));}}if(event.target.closest("[data-project-open-map]"))void projectApi.openMap(state.projectSession.projectCenterSessionId);if(action)void performWorkflowAction(action).catch(error=>showUiError(error?.message,"projectCommandFailed","Команда проекта не выполнена."));if(check)void checkCommand(check);});
  chat.addEventListener("input",()=>rememberComposer());
  chat.addEventListener("click",event=>{
    if(event.target.closest("[data-project-open-new]")){event.preventDefault();workflowExplicitNewProject=state.projectSession?.projectId;window.SidebarPanels.select(left,"new");syncWorkflowDraftView();workflowWorkers.close();left.querySelector("[data-project-new-title]")?.focus();return;}
    if(event.target.closest("[data-project-attach]")){void chooseChatMaterials().catch(error=>showUiError(error.message));return;}
    const remove=event.target.closest("[data-project-remove-attachment]");
    if(remove){const draft=chatDrafts.get(currentComposerKey());draft?.attachments.splice(Number(remove.dataset.projectRemoveAttachment),1);renderChatMaterials();return;}
    if(event.target.closest('[data-project-workflow-action="transfer"]')){void performWorkflowAction("transfer").catch(error=>showUiError(error?.[workspaceErrorCaption]?error:workspaceError("workflow.view.error.transferFailed",String(error?.message||error))));return;}
    const documentId=event.target.closest("[data-project-document]")?.dataset.projectDocument;if(documentId){state.selectedDocumentId=documentId;persist();renderWorkflow();return;}
    const channel=event.target.closest("[data-project-channel]")?.dataset.projectChannel;if(["advisor","thinker"].includes(channel)){state.chatChannel=channel;persist();renderWorkflow();return;}const answerOption=event.target.closest("[data-project-answer-option]")?.dataset.projectAnswerOption;if(answerOption){const q=state.detail?.run?.pendingQuestion,option=q?.options?.find(item=>item.id===answerOption);if(option)void workflowCommand("ANSWER_QUESTION",{questionId:q.questionId,questionRevision:q.questionRevision,optionId:option.id,answer:option.label});return;}const review=event.target.closest("[data-check-proposal]");if(review&&state.checkSession)void checkCommand("review-chat-proposal",{proposalId:review.dataset.proposalId,accepted:review.dataset.checkProposal==="accept"}).catch(error=>showUiError(error?.message,"addendumDecisionSave","Решение по дополнению не сохранено."));});
  chat.addEventListener("submit",event=>{const answerForm=event.target.closest("[data-project-answer-form]");if(answerForm){event.preventDefault();const q=state.detail?.run?.pendingQuestion,answer=String(new FormData(answerForm).get("answer")||"").trim();if(q&&answer)void workflowCommand("ANSWER_QUESTION",{questionId:q.questionId,questionRevision:q.questionRevision,answer});return;}const checkForm=event.target.closest("[data-check-chat-form]");if(checkForm){event.preventDefault();const message=String(new FormData(checkForm).get("message")||"").trim();if(message&&state.checkSession)void checkCommand("add-chat-proposal",{text:message}).catch(error=>showUiError(error?.message,"addendumSave","Дополнение не сохранено."));return;}const form=event.target.closest("[data-project-chat-form]");if(!form)return;event.preventDefault();const input=form.elements.message,message=input.value.trim();if(!message||!state.detail||(state.chatChannel==="thinker"&&!state.detail.run))return;const sendKey=currentComposerKey(),sendTaskId=state.selectedTaskId,sendProjectId=state.projectSession.projectId,sendSessionId=state.projectSession.projectCenterSessionId,sendChannel=state.chatChannel,attachments=[...(chatDrafts.get(sendKey)?.attachments||[])];if(chatPending.has(sendKey))return;const draft=chatDrafts.get(sendKey),clientRequestId=draft?.retryMessage===message&&draft.retryRequestId?draft.retryRequestId:crypto.randomUUID();chatPending.set(sendKey,{clientRequestId,sessionId:sendSessionId,taskId:sendTaskId,channel:sendChannel,expectedTaskRevision:state.detail.task.transferRevision,expectedLifecycleRevision:state.detail.task.lifecycleRevision||0});chatDrafts.set(sendKey,{message:"",attachments});input.value="";syncComposerState();void projectApi.sendMessage(sendSessionId,sendTaskId,{channel:sendChannel,message,attachments,expectedTaskRevision:state.detail.task.transferRevision,expectedRunRevision:state.detail.run?.stateRevision??null,clientRequestId}).then(async()=>{const pending=chatPending.get(sendKey);if(pending?.stopCompletion){const failure=await localReplyFailureMessage(null,pending);if(failure&&currentComposerKey()===sendKey)showUiError(failure);}chatDrafts.set(sendKey,{message:"",attachments:[]});if(state.kind==="project-workflow"&&state.projectSession?.projectId===sendProjectId){if(!navigationTarget&&state.selectedTaskId===sendTaskId)return loadWorkflow({taskId:sendTaskId,documentId:state.selectedDocumentId});scheduleWorkflowRefresh({projectId:sendProjectId,taskId:sendTaskId});}}).catch(async error=>{chatDrafts.set(sendKey,{message,attachments,retryMessage:message,retryRequestId:clientRequestId});const failure=await localReplyFailureMessage(error,chatPending.get(sendKey));if(failure&&currentComposerKey()===sendKey)showUiError(failure);}).finally(()=>{chatPending.delete(sendKey);if(state.projectSession?.projectCenterSessionId!==sendSessionId&&![...chatPending.values()].some(item=>item.sessionId===sendSessionId))void projectApi.closeSession(sendSessionId).catch(()=>{});if(composerKey===sendKey){const current=chat.querySelector("[data-project-chat-form]");if(current)current.elements.message.value=chatDrafts.get(sendKey)?.message||"";renderChatMaterials();syncComposerState();}});});
  dialog.addEventListener("change",event=>{if(event.target.matches('input[name="mode"]'))dialog.syncProjectCheckMode?.();if(event.target.matches('[name="scopeStrategy"]'))state.pendingCheckScope.scopeStrategy=event.target.value;if(event.target.matches('[name="reviewPolicyDefault"]'))state.pendingCheckScope.reviewPolicyDefault=event.target.value;});
  dialog.addEventListener("close",()=>{if(dialog.returnValue==="create")void ensureCheckSession().catch(error=>showUiError(error?.message,"checkDraftFailed","Черновик проверки не создан."));});
  transferDialog.addEventListener("submit",event=>{
    if(!event.target.matches("[data-transfer-form]")||event.submitter?.value!=="transfer")return;
    event.preventDefault();
    if(!transferTarget||!transferDialog.open)return;
    const result=submitTransfer(event.target);
    transferDialog.close("submitted");
    void result.catch(error=>showUiError(error?.[workspaceErrorCaption]?error:
      workspaceError("workflow.view.error.transferFailed",String(error?.message||error))));
  });
  transferDialog.addEventListener("close",()=>{if(!transferDialog.open)transferTarget=null;});
  settingsDialog.addEventListener("click",event=>{const copy=event.target.closest("[data-copy-project-checker]")?.dataset.copyProjectChecker;if(copy){openCheckerCopyDialog(copy);return;}const help=event.target.closest(".settings-help-trigger");if(!help)return;const box=help.getBoundingClientRect(),popover=settingsDialog.querySelector("#"+CSS.escape(help.getAttribute("popovertarget")));if(popover){popover.style.left=Math.max(12,Math.min(box.left,innerWidth-332))+"px";popover.style.top=Math.max(12,Math.min(box.bottom+8,innerHeight-230))+"px";}});
  settingsDialog.addEventListener("click",event=>{
    const checkTab=event.target.closest("[data-check-settings-tab]")?.dataset.checkSettingsTab;
    if(checkTab){checkSettingsTabs(checkTab);return;}
    const checkSave=event.target.closest("[data-check-settings-save]");
    if(checkSave){
      const form=settingsDialog.querySelector("[data-check-settings-form]"),owner=settingsDialog.dataset.checkOwner;
      showCheckSettingsMessage(form,"");
      checkSave.disabled=true;
      void saveCheckSettings().catch(error=>{
        if(settingsDialog.querySelector("[data-check-settings-form]")!==form||settingsDialog.dataset.checkOwner!==owner||!settingsDialog.open)return;
        showCheckSettingsFailure(form,error);
      }).finally(()=>{if(checkSave.isConnected)checkSave.disabled=false;});
      return;
    }
    if(event.target.closest("[data-check-settings-import]")){left.querySelector("[data-project-checker-file]")?.click();return;}const role=event.target.closest("[data-project-role-prompt]")?.dataset.projectRolePrompt;if(role){state.selectedPromptId="project-role."+role+".v1";state.settingsTab="prompts";state.settingsPanelGroup="instructions";renderProjectSettings();return;}const tab=event.target.closest("[data-settings-tab]")?.dataset.settingsTab;if(tab){state.settingsTab=tab;renderProjectSettings();}
    const projectSave=event.target.closest('[data-project-settings-save]');
    if(projectSave){
      const owner=state.settingsOwner,draft=state.settingsDraft;
      labels.settingsNotice(settingsDialog.querySelector('[data-project-settings-error]'),"");
      projectSave.disabled=true;
      void saveProjectSettings().catch(error=>{
        if(state.settingsOwner!==owner||state.settingsDraft!==draft||!settingsDialog.open)return;
        labels.showProjectSettingsFailure(settingsDialog.querySelector('[data-project-settings-error]'),error);
      }).finally(()=>{if(projectSave.isConnected)projectSave.disabled=false;});
    }
    if(event.target.closest("[data-project-prompt-save]"))void saveProjectPrompt().catch(error=>showUiError(error?.message,"instructionSave","Prompt не сохранён."));if(event.target.closest("[data-project-settings-open-map]"))void projectApi.openMap(state.projectSession.projectCenterSessionId);});
  settingsDialog.addEventListener("change",event=>{if(event.target.matches("[data-check-role-instruction-file]")){void importCheckRoleInstruction(event.target);return;}if(event.target.matches("[data-project-prompt-select]")){state.selectedPromptId=event.target.value;state.pendingPromptBundle=null;state.promptBundlePreview=null;renderProjectSettings();}else if(event.target.matches("[data-project-prompt-import]")){const file=event.target.files?.[0];if(file&&/\.(txt|md|json)$/iu.test(file.name))void importProjectPrompt(file).catch(error=>showUiError(error?.message,"instructionFileImport","Файл prompt не принят."));}else if(event.target.matches("[data-check-role-model]")){const effort=event.target.closest("[data-check-role-profile]")?.querySelector("[data-check-role-effort]"),next=preferredReasoningEffort(event.target.value,effort?.value||"",{allowAuto:true});if(effort){effort.innerHTML=reasoningOptions(event.target.value,next,{allowAuto:true});effort.value=next;}}else projectSettingChange(event.target);});
  projectApi?.subscribe?.(event=>{if(event?.domain==="project"&&!observeWorkflowReplyEvent(event))scheduleWorkflowRefresh(event);});checksApi?.subscribe?.(event=>scheduleChecksRefresh(event));
  projectApi?.subscribeJournal?.(event=>{
    if(event?.ownerType==="project-check"){
      for(const view of checkObservationViews.values())if(view.projectId===event.projectId&&view.sessionId===event.ownerId)view.history.unread=true;
      if(state.kind==="project-checks"&&viewBinding?.projectId===event.projectId&&state.checkSession?.sessionId===event.ownerId){const view=checkObservationView();view.history.unread=true;renderCheckObservation();if(view.tab==="history"&&(right.querySelector(".project-mode-right-scroll")?.scrollTop||0)<20)void loadCheckObservation("history");}
      return;
    }
    if(event?.ownerType!=="project-workflow"||!event.projectId||!event.ownerId)return;
    const key=`${event.projectId}/${event.ownerId}`,view=journalViews.get(key);
    if(view){view.unread+=1;if(state.projectSession?.projectId===event.projectId&&state.selectedTaskId===event.ownerId){const tab=right.querySelector('[data-project-right-tab="history"]');if(tab){const caption=document.createElement("span");caption.dataset.i18nKey="nav.history";caption.textContent="История";tab.replaceChildren(caption,document.createTextNode(` · ${view.unread}`));window.CanvasI18n?.bindMarked(tab);}}if(rightTab!=="history"||state.projectSession?.projectId!==event.projectId||state.selectedTaskId!==event.ownerId)return;}
    if(state.kind!=="project-workflow"||rightTab!=="history"||state.projectSession?.projectId!==event.projectId||state.selectedTaskId!==event.ownerId)return;
    clearTimeout(journalRefreshTimer);journalRefreshTimer=setTimeout(()=>void loadJournalPage(),350);
  });
  let observedAccountGeneration=null;
  window.desktopAPI?.accountSwitch?.subscribe?.(value=>{const generation=Number(value?.generation);if(!Number.isInteger(generation)||generation===observedAccountGeneration)return;observedAccountGeneration=generation;scheduleWorkflowRefresh({projectId:state.projectSession?.projectId});});
  window.addEventListener("vsc-workspace-surface",event=>{if(event.detail?.kind==="project"&&workflowHiddenDirty&&state.kind==="project-workflow"){workflowHiddenDirty=false;scheduleWorkflowRefresh({projectId:state.projectSession?.projectId,taskId:null});}});
  document.addEventListener("click",event=>{if(state.kind!=="project-checks")return;const node=event.target.closest?.(".code-map-node.project-check-finding-node");if(!node)return;const nodeId=node.dataset.codeNodeId||node.dataset.logicalNodeId,marker=(state.checkSession?.auditMap?.markers||[]).find(item=>item.nodeId===nodeId);if(marker){event.preventDefault();event.stopPropagation();state.selectedFindingId=marker.findingId;persist();renderChecks();expandProjectChat();right.querySelector(`[data-project-finding="${CSS.escape(marker.findingId)}"]`)?.scrollIntoView?.({block:"center"});}},true);
  window.addEventListener("vsc-project-opened",()=>{if(state.kind)void close({skipBackend:true});});
  function captureSelection(){
    const route=shellLoad&&shellIsVisible(shellLoad)?shellLoad.route:{},remembered=state.kind?readRoute(state.kind):{};
    if(state.kind==="project-workflow")return {projectId:state.projectSession?.projectId||null,taskId:state.selectedTaskId??route.taskId??remembered.taskId??null,documentId:state.selectedDocumentId??route.documentId??null,channel:state.selectedTaskId?state.chatChannel:route.channel||remembered.channel||state.chatChannel};
    if(state.kind==="project-checks")return {sessionId:state.checkSession?.sessionId??(Object.hasOwn(route,"sessionId")?route.sessionId:remembered.sessionId)??null,findingId:state.selectedFindingId??route.findingId??null};
    return {};
  }
  async function openWorkflowSettings({projectId,nativeProjectId,taskId}={}){const captured={...(window.desktopAPI?.workspace?.binding?.()||{})},entry=shellLoad,owner=viewOwner;if(entry?.ready)await entry.ready;const current=window.desktopAPI?.workspace?.binding?.();if(captured.projectId!==projectId||current?.projectId!==projectId||current?.contextEpoch!==captured.contextEpoch||state.kind!=='project-workflow'||viewOwner!==owner||host.activeOwner!==owner||entry&&(!shellIsVisible(entry)||entry!==shellLoad)||state.projectSession?.projectId!==nativeProjectId||state.selectedTaskId!==taskId||state.detail?.task?.taskId!==taskId)throw Error('Настройки относятся к другому проекту или задаче Внедрения.');if(settingsDialog.open){if(state.settingsOwner!==state.projectSession.projectCenterSessionId)throw Error('Открыт черновик другого родного инструмента.');}else await openProjectSettings('models',()=>{const b=window.desktopAPI.workspace.binding();return b?.projectId===projectId&&b.contextEpoch===captured.contextEpoch&&state.kind==='project-workflow'&&viewOwner===owner&&state.selectedTaskId===taskId&&state.projectSession?.projectId===nativeProjectId;});if(!settingsDialog.open||state.settingsOwner!==state.projectSession?.projectCenterSessionId||window.desktopAPI.workspace.binding()?.contextEpoch!==captured.contextEpoch||window.desktopAPI.workspace.binding()?.projectId!==projectId||state.projectSession?.projectId!==nativeProjectId||state.selectedTaskId!==taskId)throw Error('Родная форма Внедрения не подтвердила выбранный проект.');return {opened:true,projectId,nativeProjectId,taskId,scope:'future-project-settings'};}
  async function openCheckSessionSettings({projectId,sessionId}={}){const captured={...(window.desktopAPI?.workspace?.binding?.()||{})},entry=shellLoad,owner=viewOwner;if(entry?.ready)await entry.ready;const valid=()=>{const current=window.desktopAPI.workspace.binding();return current?.projectId===projectId&&current.contextEpoch===captured.contextEpoch&&state.kind==='project-checks'&&viewOwner===owner&&host.activeOwner===owner&&(!entry||shellIsVisible(entry)&&entry===shellLoad)&&state.checkSession?.sessionId===sessionId;};if(captured.projectId!==projectId||!valid())throw Error('Настройки относятся к другой проверке или проекту.');if(settingsDialog.open){if(settingsDialog.dataset.checkOwner!==checkOwner(sessionId)||!settingsDialog.querySelector('[data-check-settings-form]'))throw Error('Открыт черновик другого родного инструмента.');}else await openCheckSettings(valid);if(!valid()||!settingsDialog.open||settingsDialog.dataset.checkOwner!==checkOwner(sessionId))throw Error('Родная форма не подтвердила выбранную проверку.');return {opened:true,projectId,sessionId,scope:'selected-native-check-session',editable:!state.checkSession.readOnly&&!state.checkSession.pendingRun&&['draft','reviewing-check-brief'].includes(state.checkSession.phase)};}
  window.ProjectWorkspaceMode={openCheckSessionSettings,openWorkflowSettings,prepare,discard,activate,openShell,close,zoomBy:step=>setWorkflowZoom(workflowZoom*(step>0?1.12:1/1.12)),resetZoom:fitSelectedWorkflowDocument,get zoomPercent(){return Math.round(workflowZoom*100);},capture:captureSelection,get activeKind(){return state.kind;}};
  function showWorkflowContextDocument(id){
    const doc=state.documents.find(item=>item.documentId===id);if(!doc)return;
    rememberDocumentDraft();state.selectedDocumentId=id;persist();renderWorkflow();scrollSelectedDocument();
  }
  function showCheckContextFinding(id){
    if(!state.checkSession?.findings?.some(row=>row.findingId===id))return;
    state.selectedFindingId=id;persist();renderChecks();
    const marker=(state.checkSession.auditMap?.markers||[]).find(item=>item.findingId===id);
    const node=marker?.nodeId&&document.querySelector(`.code-map-node[data-code-node-id="${CSS.escape(marker.nodeId)}"],.code-map-node[data-logical-node-id="${CSS.escape(marker.nodeId)}"]`);node?.scrollIntoView?.({block:"center",inline:"center"});
  }
  for(const kind of ['project-workflow','project-checks'])window.CanvasContextMenus?.register({id:kind,label:kind==='project-workflow'?'Внедрение':'Проверка проекта',priority:25,
    roots:()=>kind==='project-checks'?[canvas,right,document.getElementById('canvas')]:[canvas,right],active:()=>state.kind===kind&&host.activeOwner===viewOwner,
    context:()=>[state.kind,state.selectedTaskId,state.checkSession?.sessionId,viewBinding?.contextEpoch],
    resolve:event=>{
      if(event.target.closest?.('.canvas-ui-overlay'))return false;
      const sheet=event.target.closest?.('.project-document-sheet'),finding=event.target.closest?.('[data-project-finding]'),marker=event.target.closest?.('[data-project-check-finding-ids]');
      return {documentId:sheet?.dataset.projectSheet||state.selectedDocumentId,findingId:finding?.dataset.projectFinding||marker?.dataset.projectCheckFindingIds?.split(',')[0]||state.selectedFindingId,selectionText:window.CanvasContextMenuProviders.selectedText(sheet)};
    },items:ctx=>{
      const {command,section,paged}=window.CanvasContextMenuProviders,items=[];
      if(ctx.selectionText)items.push(command('project:copy-text','Копировать текст','copy',()=>navigator.clipboard.writeText(ctx.selectionText)),{separator:true});
      if(kind==='project-workflow'){
        const docs=(state.documents||[]).filter(doc=>canvas.querySelector(`[data-project-sheet="${CSS.escape(doc.documentId)}"]`));
        const current=docs.find(doc=>doc.documentId===ctx.documentId);
        if(current)items.push(command('WF-01:'+current.documentId,'Показать документ','document',()=>showWorkflowContextDocument(current.documentId)));
        const owners=[...new Set(docs.map(documentOwner))],labels={attachment:'Исходные материалы',advisor:'Документы Ассистента',thinker:'Документы Мыслителя'};
        if(docs.length)items.push(section('wf:documents','Документы','catalog',owners.map(owner=>section('wf:owner:'+owner,labels[owner]||owner,'catalog',()=>paged(docs.filter(d=>documentOwner(d)===owner),doc=>command('WF-01:'+doc.documentId,doc.title||doc.relativePath||doc.documentId,'document',()=>showWorkflowContextDocument(doc.documentId),{current:doc.documentId===ctx.documentId}))))));
        items.push(command('WF-02','Открыть карту внедрения','groups',()=>projectApi.openMap(state.projectSession.projectCenterSessionId),{disabled:!state.projectSession}));
      }else{
        const findings=state.checkSession?.findings||[],current=findings.find(f=>f.findingId===ctx.findingId);
        if(current){
          items.push(command('CK-01:'+current.findingId,'Показать замечание','document',()=>showCheckContextFinding(current.findingId)));
          const anchors=(current.anchors||[]).filter(a=>a.path);
          if(anchors.length)items.push(section('ck:evidence','Доказательства и исходник','file',anchors.map((anchor,index)=>{const proof=(state.checkSession.evidence||[]).find(e=>(current.evidenceIds||[]).includes(e.evidenceId)&&(!e.path||e.path===anchor.path))||state.checkSession.evidence?.find(e=>(current.evidenceIds||[]).includes(e.evidenceId));return command('CK-02:'+index,anchor.path+(anchor.line?':'+anchor.line:''),'file',()=>openEvidenceSource(anchor.path,anchor.line,proof?.evidenceId));})));
        }
        if(findings.length)items.push(section('ck:findings','Замечания','catalog',()=>paged(findings,f=>command('CK-01:'+f.findingId,f.claim||f.findingId,'document',()=>showCheckContextFinding(f.findingId),{current:f.findingId===ctx.findingId}))));
        if(!findings.length)items.push({id:'ck:none',label:'Замечаний пока нет',disabled:true});
      }return items;
    }});
})();
