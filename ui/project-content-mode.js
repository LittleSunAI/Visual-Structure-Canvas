"use strict";
(() => {
  const host = window.WorkspaceModeHost, nativeApi = window.desktopAPI?.projectContent, view = window.ContentCatalogView;
  if (!host || !nativeApi || !view || !window.CanvasFolderLayout || !window.ContentCatalogSession || !window.ContentConversationSession) return;
  const api = host.readOnlyApi("project-content", nativeApi, ["read","executionContext"]);
  const {right, canvas, chat} = host.roots;
  let left=host.roots.left;
  const creationTitles=new Map();
  const esc = value => String(value ?? "").replace(/[&<>"']/g, char => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[char]));
  const labels = {found: "Найдено", selected: "Отобранное", plan: "План работы", folders: "Папки", usage: "Места использования", types: "Типы", table: "Таблица", list: "Список", small: "Мелкие", medium: "Средние", large: "Крупные"};
  const types = {text: "Тексты", image: "Изображения", video: "Видео", audio: "Аудио"};
  const evaluationTitles={errors:"Ошибки",quality:"Качество",balance:"Тематический баланс"};
  let panKey = false;
  const options = (values, selected) => values.map(value => `<option value="${value}"${value === selected ? " selected" : ""}>${labels[value]}</option>`).join("");
  const id = prefix => `${prefix}-${crypto.randomUUID()}`;
  let owner = null, binding = null, active = false, epoch = 0, taskId = null, overview = [], loading = false, error = null, tab = "execution", chosen = [], layout = null, saveTimer = null, gesture = null, settingsReady = null;
  let chatRole="advisor",chatPoll=null,messageFilter="all",progressFilter="all";
  let execution=null,executionRead=null,executionReadAgain=false,executionRequest=null,unsubscribeExecution=null;
  function executionView(){
    if(execution?.status!=='available')return null;
    const action=execution.control?.action,suffix=execution.effectUnconfirmed?'unconfirmed':execution.held?'paused':'current';
    return {...execution,ownerId:execution.operationId,title:'Наполнение · '+execution.title+(execution.effectUnconfirmed?' · Остановка не подтверждена':execution.held?' · Пауза':''),
      titleKey:'content.executionTitle.'+suffix,titleArgs:{title:execution.title},
      activeAction:execution.held&&action!=='continue'?(action==='interrupt'?'interrupt':'pause'):null,
      pendingAction:action==='continue'&&execution.stopProofRequired?'continue':execution.pauseRequested&&!execution.held?(action==='interrupt'?'interrupt':'pause'):null};
  }
  async function refreshExecution(){if(executionRead){executionReadAgain=true;return executionRead;}const token=epoch,bound={...binding},valid=()=>isCurrent(token)&&binding?.projectId===bound.projectId&&window.desktopAPI.workspace.binding()?.projectId===bound.projectId&&window.desktopAPI.workspace.binding()?.contextEpoch===bound.contextEpoch;executionRead=(async()=>{try{const value=await api.executionContext(bound);if(valid())execution=value;}catch(failure){if(valid())execution={status:'unavailable',reason:failure.message};}finally{if(valid())window.SharedChatView.get(chat.querySelector('[data-content-composer]'))?.setExecution(executionView());}})();try{await executionRead;}finally{executionRead=null;if(executionReadAgain){executionReadAgain=false;if(visible())void refreshExecution();}}}
  async function executionCommand(action){const token=epoch,bound={...binding},value=execution;if(value?.status!=='available')return;const request={operationId:value.operationId,commandId:crypto.randomUUID(),contextRevision:value.context.revision,expectedRevision:value.revision,action:action==='pause'?'pause-boundary':action};if(!executionRequest||executionRequest.projectId!==bound.projectId||executionRequest.request.operationId!==request.operationId||executionRequest.request.action!==request.action)executionRequest={projectId:bound.projectId,request};const pending=executionRequest;try{await api.controlExecution(pending.request,bound);if(executionRequest===pending)executionRequest=null;}catch(failure){if(isCurrent(token)){error=failure.message;if(/STALE_EXECUTION_REVISION|Выполнение Наполнения изменилось|TARGET_MISMATCH/.test(failure.message)&&executionRequest===pending)executionRequest=null;renderLeft();}}finally{if(isCurrent(token))void refreshExecution();}}
  const roleTitles={advisor:"Ассистент",analyst:"Аналитик",editor:"Редактор", "material-reviewer":"Проверка материалов", "implementation-reviewer":"Проверка внедрения",executor:"Дочернее Внедрение"};
  const queueStates={waiting:'waiting',active:'inProgress',stopping:'stopping',unconfirmed:'notConfirmed',completed:'completed',cancelled:'canceled',error:'error'};
  function savedToolCaption(message){
    const caption=message.toolCaption;
    return message.kind==='activity'&&['completed','failed'].includes(caption?.status)&&typeof caption.tool==='string'?caption:null;
  }
  const cardPresentation=new WeakMap();
  const errorCaptions=new WeakMap();
  function contentError(key,message){
    const failure=new Error(message);errorCaptions.set(failure,'content.error.'+key);return failure;
  }
  function taskError(failure,key){
    const diagnostic=String(failure?.message||failure);
    const detail=diagnostic.replace(/^Error invoking remote method '[^']+': (?:\w+Error: |Error: )?/u,"");
    const typed=/^\[Canvas Content:([A-Z_]+)\] [\s\S]+$/u.exec(detail)?.[1];
    if(typed==="CONTENT_STALE_REVISION")return {
      key:"content.taskSettingsStale",message:"Настройки задачи уже изменились. Ваши правки остались в черновике.",diagnostic
    };
    if(typed==="CONTENT_TASK_NOT_FOUND")return {
      key:"content.taskSettingsOwnerMissing",message:"Задача больше недоступна. Черновик сохранён.",diagnostic
    };
    const owned=errorCaptions.get(failure);
    if(owned)return {key:owned,message:detail,diagnostic};
    return {key:"content."+key,message:key==="taskSaveFailure"?"Не сохранено: "+detail:detail,args:{detail},diagnostic};
  }
  function localizeTaskError(){
    const node=left.querySelector("[data-content-task-error]");
    if(!node||!error)return;
    node.classList.add("project-mode-error");
    if(error.diagnostic)node.title=error.diagnostic;
    else node.removeAttribute("title");
    window.CanvasI18n?.bind(node,error.key,{args:error.args});
  }
  function appendContentAlert(container,failure){
    if(!failure)return;
    const alert=document.createElement('p');alert.setAttribute('role','alert');alert.textContent=failure.message;
    const key=errorCaptions.get(failure);if(key)alert.dataset.i18nKey=key;
    container.append(alert);
  }
  function localizeContentCanvas(root=canvas){
    const i18n=window.CanvasI18n;if(!visible()||!i18n?.getState().applied)return;const bind=(selector,key,options)=>{for(const node of root.querySelectorAll(selector))i18n.bind(node,key,options);};
    bind('.content-empty',taskId?'content.loadingMaterials':'content.createOrSelect');bind('.content-overlay-toolbar','content.presentation',{attribute:'aria-label'});
    for(const select of root.querySelectorAll('[data-content-choice]')){i18n.bind(select,'content.choice.'+select.dataset.contentChoice,{attribute:'aria-label'});for(const option of select.options)if(Object.hasOwn(labels,option.value))i18n.bind(option,'content.view.'+option.value);}
    bind('[data-content-search]','content.searchMaterialsField',{attribute:'aria-label'});bind('[data-content-search]','action.search',{attribute:'placeholder'});bind('[data-content-instructions]','content.showInstructions',{attribute:'title'});bind('[data-content-instructions]','content.showCardInstructions',{attribute:'aria-label'});bind('[data-content-add-selection]','content.addSelection');
    bind('[data-content-more]',session.current?.loading?'content.loading':'content.more');bind('.content-type-filter > summary','content.typeFilter',{args:()=>({suffix:layout?.filterTypes.length?' · '+layout.filterTypes.length:''})});bind('.content-type-filter > summary','content.filterTypes',{attribute:'title'});
    for(const input of root.querySelectorAll('[data-content-filter]')){const label=input.closest('label'),text=[...label.childNodes].find(n=>n.nodeType===3&&n.nodeValue.trim());if(text)i18n.bind(label,'content.type.'+input.dataset.contentFilter,{textNode:text});}
    bind('[data-content-path=""]','content.allMaterials');bind('[data-content-close-group]','content.closeGroup',{attribute:'aria-label'});for(const head of root.querySelectorAll('.content-table-header'))for(const [index,node]of [...head.children].entries())i18n.bind(node,'content.column.'+['title','type','size','instructions'][index]);
    for(const empty of [...(root.matches('[data-content-empty]')?[root]:[]),...root.querySelectorAll('[data-content-empty]')])i18n.bind(empty,empty.dataset.contentEmpty==='loaded'?'content.emptyArea':'content.loading');
    for(const card of root.querySelectorAll('[data-content-item]')){const shown=cardPresentation.get(card);if(!shown)continue;const input=card.querySelector('[data-content-check]'),body=card.querySelector('.node-body');
      const reportArgs=()=>({kind:i18n.t('content.evaluation.'+shown.evaluationKind)});
      if(shown.kind==='report'){
        const button=card.querySelector('[data-content-open]');
        i18n.bind(button,'content.evaluation.reportTitle',{args:reportArgs});
        i18n.bind(button,'content.evaluation.reportTitle',{attribute:'title',args:reportArgs});
      }
      i18n.bind(input,'content.chooseItem',{attribute:'aria-label',args:()=>({title:shown.kind==='report'?i18n.t('content.evaluation.reportTitle',reportArgs()):shown.title})});
      for(const attribute of ['title','aria-label'])i18n.bind(card.querySelector('[data-content-popout]'),'content.openGroup',{attribute});
      if(body?.firstChild?.nodeType===3){if(shown.noInstructions)i18n.bind(body,'content.noInstructions',{textNode:body.firstChild});else if(shown.folderCount!==null)i18n.bind(body,'content.materialCount.'+(i18n.getState().applied.locale!=='ru'&&i18n.pluralCategory(shown.folderCount)==='one'?'one':'other'),{textNode:body.firstChild,args:{count:shown.folderCount}});}
      if(shown.inSelection)i18n.bind(body?.querySelector('small'),'content.inSelection');
      if(shown.table){
        const type=card.querySelector(':scope > span');
        if(shown.kind!=='material')i18n.bind(type,shown.kind==='report'?'content.report':'content.folder');
        else if(Object.hasOwn(types,shown.materialType))i18n.bind(type,'content.materialType.'+shown.materialType);
      }
    }
  }
  function localizeContent(){
    const i18n=window.CanvasI18n;if(!visible()||!i18n?.getState().applied)return;
    i18n.bindMarked(left);
    i18n.bindMarked(right);
    localizeTaskError();
    const bind=(root,selector,key,options)=>{for(const node of root?.querySelectorAll(selector)||[])i18n.bind(node,key,options);};
    const skeleton=chat.querySelector('[data-shared-chat-skeleton="true"]');
    if(skeleton&&!session.current){
      const key=loading?'chat.loading':'content.chat.selectTask';
      bind(chat,'.shared-chat-loading-note',key);
      bind(skeleton,'textarea',key,{attribute:'placeholder'});
    }
    const caption=(target,key)=>{const node=target&&[...target.childNodes].find(n=>n.nodeType===3&&n.nodeValue.trim());if(node)i18n.bind(target,key,{textNode:node});};
    bind(left,'[data-content-create] [name="title"]','content.newTaskName',{attribute:'aria-label'});bind(left,'[data-content-create] [name="title"]','nav.newTask',{attribute:'placeholder'});bind(left,'[data-content-task]','content.task',{attribute:'aria-label'});bind(left,'[data-content-task] option[value=""]','content.selectTask');bind(left,'[data-content-models]','workflow.settings.tab.models');
    const analysis=left.querySelector('[data-content-run-analysis]'),evaluation=left.querySelector('[data-content-run-evaluation]');if(analysis)i18n.bind(analysis.closest('fieldset')?.querySelector('legend'),'content.searchMaterials');if(evaluation)i18n.bind(evaluation.closest('fieldset')?.querySelector('legend'),'content.separateEvaluation');
    for(const input of left.querySelectorAll('[data-content-analysis]'))caption(input.closest('label'),'content.type.'+input.dataset.contentAnalysis);
    for(const [selector,key,attribute]of [['[data-content-evaluation-scope]','evaluationScope','aria-label'],['[data-content-evaluation-kind]','evaluationKind','aria-label'],['[data-content-evaluation-criteria]','evaluationCriteria','aria-label'],['[data-content-evaluation-criteria]','criteriaPlaceholder','placeholder']])bind(left,selector,'content.'+key,{attribute});
    for(const option of left.querySelectorAll('[data-content-evaluation-scope] option'))i18n.bind(option,'content.scope.'+option.value);for(const option of left.querySelectorAll('[data-content-evaluation-kind] option'))i18n.bind(option,option.value?'content.evaluation.'+option.value:'content.selectEvaluation');
    const data=session.current,taskSettings=data?.taskDraft?.settings||data?.detail?.task.settings||{},channel=conversations.current,analyst=data&&conversations.owners.get(conversations.key(data.binding,data.taskId,'analyst')),advisor=data&&conversations.owners.get(conversations.key(data.binding,data.taskId,'advisor')),editor=data&&conversations.owners.get(conversations.key(data.binding,data.taskId,'editor')),operation=channel?.execution?.operation,busy=operation&&!['completed','cancelled','failed'].includes(operation.status),materialScope=taskSettings.evaluationScope==='materials';
    bind(left,'[data-content-run-analysis]',analyst?.pendingDiscoveryRequest?'content.retryAnalysis':'content.analysis');bind(left,'[data-content-run-analysis]','content.'+(analyst?.pendingDiscoveryRequest?'analysisHelpRetry':channel?.execution?.operations?.discover!==true?'analysisHelpConnecting':busy?'analysisHelpBusy':!taskSettings.analysisTypes?.length?'analysisHelpTypes':'analysisHelpReady'),{attribute:'title'});
    bind(left,'[data-content-run-evaluation]',analyst?.pendingEvaluationRequest?'content.retryEvaluation':materialScope?'content.evaluateSelected':'content.evaluateProject');bind(left,'[data-content-run-evaluation]',materialScope?'content.evaluationHelpMaterials':'content.evaluationHelpProject',{attribute:'title'});
    bind(left,'[data-content-receive] > summary','content.receive');for(const [selector,key]of [['[data-content-receive-source]','receiveSource'],['[data-content-receive-type]','receiveType'],['[data-content-receive-method]','receiveMethod'],['[data-content-receive-target]','receiveTarget']])bind(left,selector,'content.'+key,{attribute:'aria-label'});
    for(const option of left.querySelectorAll('[data-content-receive-source] option'))i18n.bind(option,'content.source.'+option.value);for(const option of left.querySelectorAll('[data-content-receive-type] option'))i18n.bind(option,'content.type.'+option.value);for(const option of left.querySelectorAll('[data-content-receive-method] option'))i18n.bind(option,'content.method.'+option.value);
    bind(left,'[data-content-receive-target] option[value=""]',advisor?.receiveDraft?.source==='search'?'content.target.task':'content.target.none');bind(left,'[data-content-receive-target] option[value="task"]','content.target.task');
    const source=left.querySelector('[data-content-receive-source]')?.value,method=left.querySelector('[data-content-receive-method]')?.value;bind(left,'[data-content-receive-run]','content.receive.'+(advisor?.pendingReceiveRequest?'retry':source==='search'?method==='link'?'searchLink':'searchFile':method==='link'?'link':'download'));bind(left,'[data-content-receive-run]','content.receive.'+(source==='search'?'searchHelp':method==='link'?'linkHelp':'fileHelp'),{attribute:'title'});bind(left,'[data-content-receive-url]','content.receive.'+(source==='search'?'query':'url'),{attribute:'aria-label'});bind(left,'[data-content-receive-url]','content.receive.'+(source==='search'?'queryPlaceholder':'urlPlaceholder'),{attribute:'placeholder'});
    bind(left,'[data-content-fix-mode]','content.fixMode',{attribute:'aria-label'});for(const option of left.querySelectorAll('[data-content-fix-mode] option'))if(['collect','immediate'].includes(option.value))i18n.bind(option,'content.fix.'+option.value);
    bind(left,'.content-requirements > summary','content.requirements');bind(left,'[data-content-requirement-scope]','content.requirementScope',{attribute:'aria-label'});
    for(const select of left.querySelectorAll('[data-content-requirement-scope],[data-content-receive-target]'))for(const option of select.options){if(option.value==='task')i18n.bind(option,'content.target.task');else if(option.value){const [kind,id]=option.value.split(':'),task=data?.taskDraft?{...data.detail?.task,...data.taskDraft}:data?.detail?.task,title=kind==='group'?task?.groups.find(g=>g.id===id)?.title||id:kind==='material'?data?.materials.find(m=>m.materialId===id)?.title||id:kind==='new'?data?.detail?.instructions.find(i=>i.id===id)?.scope.usage||id:null;if(title!==null&&['group','material','new'].includes(kind))i18n.bind(option,'content.target.'+kind,{args:{title}});}}
    for(const input of left.querySelectorAll('[data-content-requirement]')){const field=input.dataset.contentRequirement;if(field.startsWith('length.')){i18n.bind(input,'content.requirement.'+field,{attribute:'aria-label'});if(field==='length.unit')for(const option of input.options)i18n.bind(option,'content.requirement.unit.'+option.value);else i18n.bind(input,field==='length.min'?'content.requirement.from':'content.requirement.to',{attribute:'placeholder'});continue;}const label=input.closest('label'),text=[...label.childNodes].find(n=>n.nodeType===3&&n.nodeValue.trim());if(text)i18n.bind(label,'content.requirement.'+field,{textNode:text});i18n.bind(input,'content.requirement.'+field,{attribute:'aria-label'});i18n.bind(input,label.hasAttribute('data-content-requirement-unlimited')?'content.requirement.unlimited':'content.requirement.inherit',{attribute:'placeholder'});for(const attribute of ['title','aria-label'])i18n.bind(label.querySelector('button'),'content.requirement.clear',{attribute,args:()=>({label:i18n.t('content.requirement.'+field)})});}
    bind(left,'[data-content-clear-length]','content.requirement.clearLength',{attribute:'aria-label'});
    bind(left,'[data-content-imports] > summary','content.imports');bind(left,'[data-content-import-choose]','content.chooseFiles');bind(left,'[data-content-import-run]',advisor?.pendingImportRequest?'content.retryImport':'content.saveCopies');bind(left,'[data-content-import-run]','content.copyHelp',{attribute:'title'});
    for(const row of left.querySelectorAll('[data-content-import-file]')){
      const title=row.querySelector('small').textContent,type=row.querySelector('select');
      i18n.bind(type,'content.import.fileType',{attribute:'aria-label',args:{title}});
      for(const option of type.options)i18n.bind(option,'content.type.'+option.value);
      i18n.bind(row.querySelector('button'),'content.import.removeFile',{attribute:'aria-label',args:{title}});
    }
    for(const button of left.querySelectorAll('[data-content-import-history]'))i18n.bind(button,'content.import.'+button.dataset.contentImportHistory);
    const prep=left.querySelector('[data-content-preparation-text]');if(prep)i18n.bind(prep.closest('fieldset').querySelector('legend'),'content.prepareLegend');bind(left,'[data-content-preparation-text]','content.preparationInstruction',{attribute:'aria-label'});bind(left,'[data-content-preparation-text]','content.preparationPlaceholder',{attribute:'placeholder'});bind(left,'[data-content-run-preparation]',editor?.pendingPreparationRequest?'content.retryPreparation':'content.prepare');bind(left,'[data-content-run-preparation]','content.prepareHelp',{attribute:'title'});bind(left,'[data-content-run-paired]',editor?.pendingPreparationRequest?.type==='prepare-and-apply'?'content.retryRun':'content.prepareAndApply');bind(left,'[data-content-run-paired]','content.pairedHelp',{attribute:'title'});
    for(const button of chat.querySelectorAll('[data-content-channel]'))i18n.bind(button,'content.role.'+button.dataset.contentChannel);
    bind(chat,'[data-content-message-filter]','content.chat.filter',{attribute:'aria-label'});for(const option of chat.querySelectorAll('[data-content-message-filter] option'))i18n.bind(option,'content.chat.filter.'+option.value);bind(chat,'[data-content-older]','content.chat.older');bind(chat,'[data-content-history-empty]',channel?.history?'content.chat.empty':'content.chat.loading');
    if(channel&&!channel.error?.message&&!(channel.role==='executor'&&channel.history?.reason)){const supported=channel.execution?.channels.some(c=>c.role===channel.role&&c.sendSupported),notice=channel.role==='executor'?'executorNotice':channel.pendingRequest?'pendingNotice':busy?'busyNotice':supported?channel.draft.attachments?.some(ref=>ref.scope?.kind==='material')?'linksNotice':'discussionNotice':'unsupportedNotice';bind(chat,'.content-chat-notice','content.chat.'+notice);}
    bind(chat,'[data-content-composer] textarea','content.discussion',{attribute:'aria-label'});bind(chat,'[data-content-composer] button[type="submit"]','content.sendDiscussion',{attribute:'aria-label'});
    for(const [selector,key]of [['[data-content-chat-attach]','content.chatImport'],['[data-content-chat-task]','content.chatTask'],['[data-content-chat-create]','content.chatNewTask']])for(const attribute of ['title','aria-label'])bind(chat,selector,key,{attribute});
    i18n.bindMarked(chat.querySelector('.content-channel-history'));
    i18n.bindMarked(chat.querySelector('.content-draft-attachments'));
    for(const body of chat.querySelectorAll('[data-content-tool-status]')){
      const {contentToolStatus,contentToolName}=body.dataset;
      i18n.bind(body,'content.progress.tool.'+contentToolStatus,{args:{tool:contentToolName}});
    }
    bind(right,'[data-content-loaded-count]',data?.loaded?'content.loadedCount':'content.catalogNotLoaded',{args:()=>({count:data?.materials.length||0,more:data?.exhausted?'':i18n.t('content.nextPage')})});bind(right,'[data-content-selected-count]','content.selectedCount',{args:()=>({count:layout?.selectedIds.length||0})});
    bind(right,'[data-content-layout-error]','content.layoutSaveFailed',{args:()=>({detail:data?.saveError?.message??''})});
    bind(right,'[data-content-execution-status]','content.execution.'+(['created','waiting','running','paused','unknown','completed','cancelled','failed'].includes(channel?.execution?.operation?.status)?channel.execution.operation.status:'none'));
    for(const button of right.querySelectorAll('[data-content-channel]'))i18n.bind(button,'content.channelCount',{args:()=>({role:i18n.t('content.role.'+button.dataset.contentChannel),count:channel?.execution?.channels.find(c=>c.role===button.dataset.contentChannel)?.total||0})});bind(right,'[data-content-channels-help]','content.channelsHelp');bind(right,'[data-content-open-material]','content.openMaterial');bind(right,'[data-content-go-instruction]','content.goInstruction');
    bind(contentModelsDialog,'h2','content.models');bind(contentModelsDialog,'header button[value="cancel"]','action.close',{attribute:'aria-label'});bind(contentModelsDialog,'footer button[value="cancel"]','action.cancel');bind(contentModelsDialog,'[data-content-model-save]','action.save');
    for(const role of Object.keys(roleTitles)){const model=contentModelsDialog.querySelector('[data-content-model-role="'+role+'"][data-content-model-field="modelId"]'),card=model?.closest('.settings-model-card');if(!card)continue;const args=()=>({role:i18n.t('content.role.'+role)});bind(card,'.check-role-title strong','content.role.'+role);i18n.bind(model,'content.modelRole',{attribute:'aria-label',args});i18n.bind(model.closest('label').querySelector('.sr-only'),'settings.model');i18n.bind(model.querySelector('option[value=""]'),'models.application');const effort=card.querySelector('[data-content-model-field="reasoningEffort"]');i18n.bind(effort,'content.effortRole',{attribute:'aria-label',args});i18n.bind(effort.closest('label').querySelector('.sr-only'),'settings.reasoning');for(const option of effort.options){if(!option.value)i18n.bind(option,'content.applicationReasoning');else if(['low','medium','high','xhigh','max','ultra'].includes(option.value))i18n.bind(option,'models.rawEffort.'+option.value);}}
  }
  window.CanvasI18n?.subscribe(()=>{localizeContent();localizeContentCanvas();});
  const conversations=new window.ContentConversationSession.ConversationSession({api,storage:localStorage,createId:()=>id("content-discuss"),onChange:channel=>{
    if(!visible() || channel.taskId!==taskId || channel.binding.projectId!==binding.projectId || channel.binding.contextEpoch!==binding.contextEpoch)return;
    renderChatDraft();renderRight();renderLeft();
    const data=session.current,op=channel.execution?.operation;
    if(data&&channel.execution?.taskRevision>(data.detail?.task?.revision||0))void session.refreshDetail(data);
    if(data&&op?.type==="discover"&&op.status==="completed"&&op.resultRef&&data.refreshedDiscovery!==op.id){data.refreshedDiscovery=op.id;void session.refreshCatalog(data);}
    if(data&&op?.type==="evaluate"&&op.status==="completed"&&op.resultRef)void loadEvaluation(data,op.id);
    if(data&&(op?.type==="prepare"&&op.status==="completed"&&op.resultRef||op?.type==="prepare-and-apply"&&op.preparationBoundaryRef&&!["cancelled","failed"].includes(op.status))&&data.prepared?.operationId!==op.id)void loadPrepared(data,op.id);
  }});
  const draftKey = (bound, task) => `vsc-content-layout:${bound.projectId}:${task}`;
  const taskDraftKey = data => `vsc-content-task-draft:${data.binding.projectId}:${data.taskId}`;
  const routeKey = bound => `vsc-workspace-route-v2:${bound.projectId}:project-content`;
  const visible = () => active && host.activeOwner === owner;
  const isCurrent = token => visible() && token === epoch;
  const capture = () => ({taskId, set: layout?.set || "found", grouping: layout?.grouping || "folders", view: layout?.view || "medium", tab,chatRole});
  function remember() {if (!binding) return; try {localStorage.setItem(routeKey(binding), JSON.stringify(capture()));} catch {}}
  function readLocal(key) {try {return JSON.parse(localStorage.getItem(key) || "null");} catch {return null;}}
  const session = new window.ContentCatalogSession.CatalogSession({api, onChange: data => {
    if (!visible() || data.taskId !== taskId || data.binding.projectId !== binding.projectId || data.binding.contextEpoch !== binding.contextEpoch) return;
    if (data.layout && !layout) restoreLayout(data);
    if (data.detail) chosen = data.taskDraft?.selectedMaterialIds || data.detail.task.selectedMaterialIds || [];
    render();
  }});
  function freshLayout() {return {set: "found", grouping: "folders", view: "medium", query: "", filterTypes: [], selectedIds: [], showInstructions: false, viewport: {x: 0, y: 0, zoom: 1}, groups: [{id: "main", path: "", grouping: "folders", x: 24, y: 68, width: Math.min(740, Math.max(340, canvas.clientWidth - 48)), height: Math.min(480, Math.max(180, canvas.clientHeight - 100)), scrollTop: 0}]};}
  function restoreLayout(data) {
    const local = readLocal(draftKey(data.binding, data.taskId));
    layout = view.normalizeLayout(local?.layout || data.layout?.layout, freshLayout());
    data.layoutRevision = data.layout?.revision || 0;
    data.confirmedLayout = JSON.stringify(view.normalizeLayout(data.layout?.layout,freshLayout()));
    // Exact pending request survives a lost ACK and navigation; edits wait for
    // its receipt before the next revision is sent.
    data.pendingLayoutRequest = local?.pendingRequest || null;
    const taskLocal = readLocal(taskDraftKey(data));
    data.taskDraft = taskLocal?.patch || {}; data.pendingTaskRequest = taskLocal?.pendingRequest || null;
    for (const [request, type] of [[data.pendingLayoutRequest, "layout"], [data.pendingTaskRequest, "task"]]) {
      if (request && (request.taskId !== data.taskId || request.type !== type)) throw Object.assign(Error("Сохранённая команда относится к другой задаче. Черновик сохранён; команда не отправлена."), {code: "CONTENT_TARGET_MISMATCH"});
    }
    chosen = data.taskDraft.selectedMaterialIds || data.detail?.task.selectedMaterialIds || [];
  }
  function localLayout(data = session.current) {
    if (!data || !layout) return;
    try {localStorage.setItem(draftKey(data.binding, data.taskId), JSON.stringify({layout, pendingRequest: data.pendingLayoutRequest || null}));} catch {}
  }
  function changed() {remember(); localLayout(); clearTimeout(saveTimer); const data = session.current; saveTimer = setTimeout(() => {void saveLayout(data);}, 250);}
  async function saveLayout(data = session.current) {
    if (!data?.detail || !layout || data !== session.current || data.savingLayout) return;
    const serialized=JSON.stringify(layout);
    if(!data.pendingLayoutRequest&&serialized===data.confirmedLayout)return;
    const pinned=JSON.parse(serialized);
    data.pendingLayoutRequest ||= {type: "layout", commandId: id("content-layout"), taskId: data.taskId, expectedRevision: data.layoutRevision || 0, layout: pinned};
    localLayout(data); data.savingLayout = true;
    try {
      const ack = await api.save(data.pendingLayoutRequest, data.binding);
      data.layoutRevision = ack.revision; const sent = data.pendingLayoutRequest.layout; data.confirmedLayout=JSON.stringify(sent); data.pendingLayoutRequest = null; data.saveError = null;
      if (data === session.current && visible()) {localLayout(data); if (JSON.stringify(sent) !== JSON.stringify(layout)) {data.savingLayout = false; changed();}}
    } catch (failure) {data.saveError = failure;}
    finally {data.savingLayout = false; if (data === session.current && visible()) {localLayout(data); renderRight();}}
  }
  async function openTask(next) {
    contentModelsDialog.close();
    window.ContentDocumentWorkbench?.close();
    conversations.detach();
    if(taskId!==next)error=null;
    taskId = next; layout = null; chosen = []; remember(); const token = epoch;
    if (!next) {session.detach(); render(); return;}
    const result = await session.open(binding, next);
    if (!isCurrent(token) || result.status === "superseded") return;
    if (!layout && result.owner) restoreLayout(result.owner);
    if (result.owner?.pendingLayoutRequest) void saveLayout(result.owner);
    if (result.owner?.pendingTaskRequest || Object.keys(result.owner?.taskDraft || {}).length) void saveTaskDraft(result.owner);
    render();
    const previousEvaluation=readLocal(`vsc-content-evaluation-last:${dataProject(result.owner)}:${next}`);
    if(result.owner&&typeof previousEvaluation?.operationId==="string")void loadEvaluation(result.owner,previousEvaluation.operationId);
  }
  function dataProject(data){return data?.binding.projectId||binding.projectId;}
  async function loadEvaluation(data,operationId){
    if(!session.valid(data)||data.evaluation?.operationId===operationId||data.evaluationLoading)return;
    data.evaluationLoading=true;
    try{const result=await api.read({type:"evaluation-report",taskId:data.taskId,operationId},data.binding);
      if(!session.valid(data))return;
      if(result.projectId!==data.binding.projectId||result.taskId!==data.taskId||result.operationId!==operationId||!result.wholeConfirmed)throw contentError('evaluationUnconfirmed',"Отчёт ещё не подтверждён целиком.");
      data.evaluation=result;data.evaluationError=null;try{localStorage.setItem(`vsc-content-evaluation-last:${data.binding.projectId}:${data.taskId}`,JSON.stringify({operationId}));}catch{}
    }catch(failure){if(session.valid(data))data.evaluationError=failure;}
    finally{data.evaluationLoading=false;if(session.valid(data)&&visible()){renderCanvas();renderRight();}}
  }
  function openEvaluation(){
    const value=session.current?.evaluation;if(!value?.wholeConfirmed||!visible())return;
    window.ContentDocumentWorkbench?.close();
    const {request,analysisTypes,text}=value.report,selected=request.scope==="materials";
    window.ContentViewer.openPreview({kind:"text",markdown:true,content:text},{title:`Отчёт · ${evaluationTitles[request.kind]}`,contentContext:{mount:({frame,card,left,right})=>{
      const fit=()=>{const g=window.ContentDocumentLayout.fit({documentWidth:620,leftWidth:190,rightWidth:210},innerWidth);frame.style.setProperty("--content-document-width",`${g.documentWidth}px`);for(const side of ["left","right"]){frame.style.setProperty(`--content-${side}-width`,`${g[side+"Width"]}px`);(side==="left"?left:right).hidden=!g[side+"Open"];}};
      left.innerHTML=`<header class="content-panel-head" data-i18n-key="content.evaluation.criteriaHeading">Критерии</header><div class="content-panel-scroll"><p${request.criteria?'':' data-i18n-key="content.evaluation.defaultCriteria"'}>${esc(request.criteria||"Уместные критерии выбранного вида оценки")}</p><small data-content-report-scope>${selected?`Отобранных материалов: ${request.materialIds.length}`:"Проект"} · ${analysisTypes.map(type=>esc(types[type]||type)).join(", ")}</small></div>`;
      right.innerHTML='<header class="content-panel-head" data-i18n-key="content.evaluation.result">Результат оценки</header><div class="content-panel-scroll"><p data-i18n-key="content.evaluation.completed">Отдельная оценка завершена.</p><p data-i18n-key="content.evaluation.limits">Охват частичный. Материалы не приняты; изменения не применялись.</p></div>';
      const i18n=window.CanvasI18n;
      i18n?.bindMarked(left);i18n?.bindMarked(right);
      const removeTitle=i18n?.bind(card.querySelector('.content-viewer-title'),'content.evaluation.reportTitle',{args:()=>({kind:i18n.t('content.evaluation.'+request.kind)})});
      const removeClose=i18n?.bind(card.querySelector('.content-viewer-close'),'content.evaluation.closeReport',{attribute:'aria-label'});
      i18n?.bind(left.querySelector('[data-content-report-scope]'),'content.evaluation.reportScope',{args:()=>({
        scope:selected?i18n.t('content.evaluation.selectedCount',{count:request.materialIds.length}):i18n.t('content.evaluation.project'),
        types:analysisTypes.map(type=>Object.hasOwn(types,type)?i18n.t('content.type.'+type):type).join(', ')
      })});
      fit();window.addEventListener("resize",fit);
      return()=>{window.removeEventListener("resize",fit);removeTitle?.();removeClose?.();card.querySelector('.content-viewer-close').setAttribute('aria-label','Закрыть просмотр');};
    }}});
  }
  function openShell(route = {}) {
    conversations.detach();
    epoch += 1; active = true; binding = {...window.desktopAPI.workspace.binding()};
    execution=null;executionRequest=null;unsubscribeExecution?.();const executionEpoch=epoch,executionBinding={...binding};unsubscribeExecution=api.subscribeExecution?.(event=>{if(isCurrent(executionEpoch)&&event.projectId===executionBinding.projectId)void refreshExecution();});void refreshExecution();
    const saved = {...(readLocal(routeKey(binding)) || {}), ...route}; taskId = saved.taskId || null; tab = ["execution", "info", "chats"].includes(saved.tab) ? saved.tab : "execution";
    chatRole=window.ContentConversationSession.roles.includes(saved.chatRole)?saved.chatRole:"advisor";
    owner = host.activate("project-content", {chatLabel: "Наполнение · обсуждение материалов"});
    host.app.classList.add("project-content-mode"); for (const root of Object.values(host.roots)) root.classList.add("content-mode-root");
    overview = []; error = null; layout = null; chosen = []; session.detach(); loading = true; render();
    clearInterval(chatPoll);chatPoll=setInterval(()=>{if(visible())void conversations.refresh();},2500);
    const token = epoch, capturedBinding = binding;
    settingsReady=api.read({type: "overview", options: {limit: 100}}, capturedBinding).then(async result => {
      if (!isCurrent(token)) return;
      overview = result.records; loading = false;
      const next = taskId || overview[0]?.id || null;
      await openTask(next);
    }).catch(failure => {if (isCurrent(token)) {loading = false; error = taskError(failure,"taskLoadFailure"); render();}});
    return true;
  }
  function close() {
    if (!active) return;
    contentModelsDialog.close();
    unsubscribeExecution?.();unsubscribeExecution=null;
    window.ContentDocumentWorkbench?.close();
    clearInterval(chatPoll);chatPoll=null;conversations.detach();
    cancelGesture();
    panKey = false;
    remember(); localLayout(); clearTimeout(saveTimer);
    // Begin an addressed save while the captured project binding is still
    // current. Late completion belongs to that owner and never renders here.
    void saveLayout(session.current);
    epoch += 1; active = false; session.detach(); gesture = null;
    host.app.classList.remove("project-content-mode"); for (const root of Object.values(host.roots)) root.classList.remove("content-mode-root");
    host.deactivate(owner); owner = null;
  }
  function renderLeft({taskSettingsOnly=false}={}) {
    const leftOwner=JSON.stringify([binding?.projectId,binding?.contextEpoch,epoch,taskId,session.current?.generation||0]),sameOwner=left.dataset.contentOwner===leftOwner;
    // A settings ACK can arrive after pointerdown blurred the criteria field
    // but before pointerup activates the next checkbox. Keep those native DOM
    // nodes mounted; replacing the form here drops that genuine click.
    if(taskSettingsOnly&&sameOwner&&session.current?.detail&&left.querySelector("[data-content-evaluation-criteria]")){
      let notice=left.querySelector("[data-content-task-error]");
      if(error){if(!notice){notice=document.createElement("p");notice.dataset.contentTaskError="";notice.setAttribute("role","alert");left.querySelector("[data-content-task]").after(notice);}notice.textContent=error.message;localizeTaskError();}
      else notice?.remove();
      renderAnalysisButton();return;
    }
    const priorTitle=creationTitles.get(binding?.projectId)||"",focused=document.activeElement,focus=sameOwner&&left.contains(focused)?{selector:focused.matches("[data-content-receive-url]")?"[data-content-receive-url]":focused.matches("[data-content-evaluation-criteria]")?"[data-content-evaluation-criteria]":focused.matches("[data-content-evaluation-kind]")?"[data-content-evaluation-kind]":focused.matches("[name=title]")?"[name=title]":focused.matches("[data-content-preparation-text]")?"[data-content-preparation-text]":focused.dataset.contentRequirement?`[data-content-requirement="${focused.dataset.contentRequirement}"]`:null,start:focused.selectionStart,end:focused.selectionEnd}:null;
    const data = session.current, task = data?.detail ? {...data.detail.task, ...data.taskDraft} : null;
    const liveLeft=left,staged=document.createElement("div");left=staged;try{
    left.innerHTML = `<header class="content-panel-head">Наполнение</header><div class="content-panel-scroll"><form data-content-create><input name="title" aria-label="Название новой задачи" placeholder="Новая задача"><button type="submit">＋</button></form><select data-content-task aria-label="Задача"><option value="">Выберите задачу</option>${(task&&taskId&&!overview.some(item=>item.id===taskId)?[...overview,{id:taskId,title:task.title}]:overview).map(item => `<option value="${esc(item.id)}"${item.id === taskId ? " selected" : ""}>${esc(item.title || "Без названия")}</option>`).join("")}</select>${loading ? "<p>Загрузка задач…</p>" : ""}${error ? `<p data-content-task-error role="alert">${esc(error.message)}</p>` : ""}<button type="button" data-content-models${task?"":" disabled"}>Модели</button><fieldset${!task ? " disabled" : ""}><legend>Искать материалы</legend>${Object.entries(types).map(([key, title]) => `<label><input type="checkbox" data-content-analysis="${key}"${task?.settings.analysisTypes?.includes(key) ? " checked" : ""}> ${title}</label>`).join("")}<button type="button" data-content-run-analysis>Анализировать</button></fieldset><fieldset${!task?" disabled":""}><legend>Отдельная оценка</legend><select data-content-evaluation-scope aria-label="Область оценки"><option value="project">Весь проект</option><option value="materials"${task?.settings.evaluationScope==="materials"?" selected":""}>Отобранные материалы</option></select><select data-content-evaluation-kind aria-label="Вид оценки"><option value="">Выберите оценку</option>${Object.entries(evaluationTitles).map(([kind,title])=>`<option value="${kind}"${task?.settings.evaluationKind===kind?" selected":""}>${title}</option>`).join("")}</select><textarea data-content-evaluation-criteria aria-label="Критерии оценки" rows="2" placeholder="Критерии и пожелания">${esc(task?.settings.evaluationCriteria||"")}</textarea><button type="button" data-content-run-evaluation>Оценить проект</button></fieldset></div>`;
    left.dataset.contentOwner=leftOwner;
    left.querySelector("[name=title]").value=priorTitle;
    renderImportControls(data,task);
    renderReceiveControls(data,task);
    renderPreparationControls(data,task);
    window.SidebarPanels.taskSelector(left,{selector:"[data-content-task]",container:".content-panel-scroll",createSelector:"[data-content-create]",ownerKey:leftOwner});
    }finally{left=liveLeft;}
    if(sameOwner)window.SidebarPanels.adopt(left,staged);else left.replaceChildren(...staged.childNodes);left.dataset.contentOwner=leftOwner;
    window.SidebarPanels.bindTaskButtons(left,"[data-content-task]");
    if(focus?.selector){const next=left.querySelector(focus.selector);next?.focus({preventScroll:true});if(next?.setSelectionRange&&focus.start!==null)next.setSelectionRange(focus.start,focus.end);}
    renderAnalysisButton();
  localizeContent();
  }

  const contentModelsDialog=document.createElement('dialog');contentModelsDialog.className='project-settings-dialog content-models-dialog';document.body.append(contentModelsDialog);
  let contentModelsGeneration=0;
  contentModelsDialog.addEventListener('close',()=>{contentModelsGeneration++;});
  async function openContentModels(){
    const data=session.current;if(!data?.detail||!session.valid(data))return;
    const generation=++contentModelsGeneration,current=()=>generation===contentModelsGeneration&&session.current===data&&session.valid(data)&&visible();
    let catalog=[],catalogError='',saving=false,draft=structuredClone((data.taskDraft?.settings||data.detail.task.settings).roleProfiles||{});
    const render=()=>{
      if(!current())return;
      window.SidebarPanels.set(contentModelsDialog,`<form method="dialog"><header><div><h2>Модели Наполнения</h2><small>${esc(data.detail.task.title)}</small></div><button value="cancel" aria-label="Закрыть">×</button></header><section class="project-settings-body">${catalogError?`<p class="project-mode-error" role="status">${esc(catalogError)}</p>`:''}<div class="settings-model-grid">${Object.entries(roleTitles).map(([role,title])=>{
        const profile=draft[role]||{},models=[...catalog];if(profile.modelId&&!models.some(item=>item.id===profile.modelId))models.unshift({id:profile.modelId,displayName:profile.modelId});
        const model=models.find(item=>item.id===profile.modelId),efforts=(model?.supportedReasoningEfforts||[]).map(item=>typeof item==='string'?item:item.reasoningEffort).filter(Boolean);if(profile.reasoningEffort&&!efforts.includes(profile.reasoningEffort))efforts.unshift(profile.reasoningEffort);
        return `<section class="settings-model-card"><div class="check-role-title"><strong>${esc(title)}</strong></div><label><span class="sr-only">Модель</span><select data-content-model-role="${role}" data-content-model-field="modelId" aria-label="Модель: ${esc(title)}"><option value="">Модель приложения</option>${models.map(item=>`<option value="${esc(item.id)}"${profile.modelId===item.id?' selected':''}>${esc(item.displayName||item.id)}</option>`).join('')}</select></label><label><span class="sr-only">Рассуждение</span><select data-content-model-role="${role}" data-content-model-field="reasoningEffort" aria-label="Рассуждение: ${esc(title)}"><option value="">Настройка приложения</option>${efforts.map(value=>`<option value="${esc(value)}"${profile.reasoningEffort===value?' selected':''}>${esc(value)}</option>`).join('')}</select></label></section>`;
      }).join('')}</div></section><footer><span data-content-model-error class="project-mode-error" role="alert"></span><button value="cancel">Отмена</button><button type="button" class="primary" data-content-model-save${saving?" disabled":""}>Сохранить</button></footer></form>`);
      window.SidebarPanels.compactModels(contentModelsDialog);localizeContent();
      contentModelsDialog.onchange=event=>{const role=event.target.dataset.contentModelRole,field=event.target.dataset.contentModelField;if(!current()||!role||!field)return;draft[role]={...(draft[role]||{}),[field]:event.target.value};if(field==='modelId'){const model=catalog.find(item=>item.id===event.target.value),efforts=(model?.supportedReasoningEfforts||[]).map(item=>typeof item==='string'?item:item.reasoningEffort).filter(Boolean);if(efforts.length&&!efforts.includes(draft[role].reasoningEffort))draft[role].reasoningEffort=efforts.includes('high')?'high':efforts[0];render();}};
      contentModelsDialog.onclick=event=>{const button=event.target.closest('[data-content-model-save]');if(!button||!current()||saving)return;saving=true;button.disabled=true;void(async()=>{
        while(data.taskSaveInFlight)await data.taskSaveInFlight;if(!current())return;
        if(data.pendingTaskRequest)throw Error('Предыдущие настройки ещё не сохранены. Повторите сохранение задачи.');
        const profiles=structuredClone(draft);for(const role of Object.keys(roleTitles)){if(!profiles[role])continue;for(const key of ['modelId','reasoningEffort'])if(!profiles[role][key])delete profiles[role][key];if(!Object.keys(profiles[role]).length)delete profiles[role];}
        data.taskDraft||={};data.taskDraft.settings={...(data.taskDraft.settings||data.detail.task.settings),roleProfiles:profiles};persistTaskDraft(data);await saveTaskDraft(data);
        if(!current())return;if(data.pendingTaskRequest||data.taskDraft.settings)throw Error(error||'Настройки не подтверждены.');contentModelsDialog.close();
      })().catch(failure=>{if(current())contentModelsDialog.querySelector('[data-content-model-error]').textContent=failure.message;}).finally(()=>{saving=false;if(current())contentModelsDialog.querySelector('[data-content-model-save]').disabled=false;});};
    };
    render();contentModelsDialog.showModal();
    try{const value=await window.desktopAPI.codex.loadModels();if(!current())return;catalog=(value?.modelCatalog?.models||[]).filter(item=>item.id);if(!catalog.length)catalogError='Каталог моделей пока недоступен. Сохранённые значения оставлены.';}catch(failure){if(!current())return;catalogError=failure.message;}
    render();
  }


  function renderReceiveControls(data,task){
    if(!data?.detail||!task)return;
    const advisor=conversations.owners.get(conversations.key(data.binding,data.taskId,"advisor")),draft=advisor?.receiveDraft||{url:"",type:"image",target:""},box=document.createElement("details");box.dataset.contentReceive="";box.open=Boolean(data.receiveOpen);box.innerHTML="<summary>Получить материалы</summary>";box.querySelector("summary").addEventListener("click",()=>{if(session.valid(data))data.receiveOpen=!box.open;});
    const source=document.createElement('select');source.dataset.contentReceiveSource='';source.setAttribute('aria-label','Источник материала');for(const [value,title]of [['url','По ссылке'],['search','Найти в интернете']]){const option=document.createElement('option');option.value=value;option.textContent=title;source.append(option);}source.value=draft.source||'url';let activeSource=source.value;
    const url=document.createElement("input");url.dataset.contentReceiveUrl="";
    const type=document.createElement("select");type.dataset.contentReceiveType="";type.setAttribute("aria-label","Тип получаемого материала");for(const [value,title]of Object.entries(types)){const option=document.createElement("option");option.value=value;option.textContent=title;type.append(option);}type.value=draft.type;
    const method=document.createElement('select');method.dataset.contentReceiveMethod='';method.setAttribute('aria-label','Способ получения');for(const [value,title]of [['file','Скачать файл'],['link','Сохранить ссылку']]){const option=document.createElement('option');option.value=value;option.textContent=title;method.append(option);}method.value=draft.method||'file';
    const target=document.createElement("select");target.dataset.contentReceiveTarget="";target.setAttribute("aria-label","Назначение получаемого материала");
    const choices=[["","Без назначения"],["task","Вся задача"],...task.groups.map(g=>["group:"+g.id,"Группа: "+(g.title||g.id)]),...[...new Set([...task.selectedMaterialIds,...task.groups.flatMap(g=>g.materialIds||[])])].map(id=>["material:"+id,"Материал: "+(data.materials.find(m=>m.materialId===id)?.title||id)]),...data.detail.instructions.filter(i=>i.scope.kind==="new").map(i=>["new:"+i.id,"Добавление: "+(i.scope.usage||i.id)])];
    for(const [value,title]of choices){const option=document.createElement("option");option.value=value;option.textContent=title;target.append(option);}target.value=draft.target;
    const receive=document.createElement("button");receive.type="button";receive.dataset.contentReceiveRun="";
    const configure=()=>{const search=activeSource==='search';url.type=search?'text':'url';url.maxLength=search?4000:8192;url.placeholder=search?'Что найти…':'https://…';url.setAttribute('aria-label',search?'Поисковый запрос':'Ссылка на материал');url.value=advisor?.receiveDraft?.[search?'query':'url']||'';target.options[0].textContent=search?'Вся задача':'Без назначения';};configure();
    const label=()=>{const search=source.value==='search';receive.textContent=advisor?.pendingReceiveRequest?'Повторить получение':search?method.value==='link'?'Найти и сохранить ссылку':'Найти и получить файл':method.value==='link'?'Проверить и сохранить ссылку':'Скачать файл';receive.title=search?'Выполнить поиск, проверить найденный адрес и назначить материал выбранному месту. Подготовка и применение выполняются отдельно.':method.value==='link'?'Проверить доступность и сохранить адрес для выбранного места. Подключение к проекту готовится отдельно.':'Сохранить отдельную копию и назначить выбранному месту. Подготовка и проверка качества выполняются отдельно.';};
    const locked=Boolean(advisor?.receiving||advisor?.pendingReceiveRequest);for(const control of [source,url,type,target,method])control.disabled=locked;
    const update=()=>{label();const capability=source.value==='search'?advisor?.execution?.operations?.receive?.search:advisor?.execution?.operations?.receive;receive.disabled=Boolean(advisor?.receiving||!advisor?.pendingReceiveRequest&&(!url.value.trim()||capability?.[method.value]!==true));if(box.isConnected)localizeContent();};update();
    const edit=()=>{if(!session.valid(data)||!advisor||locked)return;advisor.receiveDraft={...advisor.receiveDraft,[activeSource==='search'?'query':'url']:url.value,source:source.value,type:type.value,target:target.value,method:method.value};conversations.persist(advisor);update();};source.addEventListener('change',()=>{edit();activeSource=source.value;configure();update();});url.addEventListener("input",edit);type.addEventListener("change",edit);target.addEventListener("change",edit);method.addEventListener('change',edit);receive.addEventListener("click",()=>void startReceive(data));box.append(source,url,type,method,target,receive);if(data.receiveError){const warning=document.createElement("p");warning.setAttribute("role","alert");warning.textContent=data.receiveError.message;box.append(warning);}left.querySelector(".content-panel-scroll").append(box);
  }
  async function startReceive(data){
    if(!session.valid(data))return;const token=epoch;chatRole="advisor";remember();renderChatDraft();const channel=conversations.current;
    try{await conversations.refresh(channel);if(!isCurrent(token)||!session.valid(data)||!conversations.valid(channel))return;await conversations.receiveMaterials(channel);if(session.valid(data))data.receiveError=null;}
    catch(failure){if(session.valid(data))data.receiveError=failure;}finally{if(session.valid(data)&&visible())renderLeft();}
  }
  async function refreshReceivedTask(data,operationId){
    if(!session.valid(data)||data.refreshingReceived===operationId||data.refreshedReceived===operationId)return;data.refreshingReceived=operationId;
    try{const detail=await api.read({type:"task",taskId:data.taskId},data.binding);if(!session.valid(data))return;if(detail.operation?.id!==operationId)return;data.detail=detail;data.refreshedReceived=operationId;if(visible())renderRight();}
    catch(failure){if(session.valid(data))data.receiveError=failure;}finally{if(data.refreshingReceived===operationId)data.refreshingReceived=null;}
  }
  const preparationTextKey=data=>`vsc-content-preparation-text:${data.binding.projectId}:${data.taskId}`;
  function renderImportControls(data,task){
    if(!data?.detail||!task)return;
    const advisor=conversations.owners.get(conversations.key(data.binding,data.taskId,'advisor')),box=document.createElement('details');box.dataset.contentImports='';box.open=Boolean(data.importOpen);box.innerHTML='<summary>Ваши материалы</summary>';box.querySelector('summary').addEventListener('click',()=>{if(session.valid(data))data.importOpen=!box.open;});
    const choose=document.createElement('button');choose.type='button';choose.dataset.contentImportChoose='';choose.textContent='Выбрать файлы';choose.disabled=Boolean(data.importPicking||advisor?.importing||advisor?.pendingImportRequest);choose.addEventListener('click',()=>void chooseImportFiles(data));box.append(choose);
    for(const [index,file]of (advisor?.importDraft||[]).entries()){
      const row=document.createElement('div'),title=document.createElement('small'),type=document.createElement('select'),remove=document.createElement('button');row.className='content-import-file';row.style.display='grid';row.style.gridTemplateColumns='minmax(0,1fr) 84px 24px';title.style.overflow='hidden';title.style.textOverflow='ellipsis';title.style.whiteSpace='nowrap';title.textContent=file.title;title.title=file.sourcePath;type.setAttribute('aria-label','Тип '+file.title);
      row.dataset.contentImportFile='';
      for(const [value,name]of Object.entries(types)){const option=document.createElement('option');option.value=value;option.textContent=name;type.append(option);}type.value=file.type;type.disabled=Boolean(advisor.pendingImportRequest||advisor.importing);type.addEventListener('change',()=>{if(!session.valid(data)||advisor.pendingImportRequest||advisor.importing)return;file.type=type.value;conversations.persist(advisor);});
      remove.type='button';remove.textContent='×';remove.setAttribute('aria-label','Убрать '+file.title);remove.disabled=type.disabled;remove.addEventListener('click',()=>{if(!session.valid(data)||advisor.pendingImportRequest||advisor.importing)return;advisor.importDraft.splice(index,1);conversations.persist(advisor);renderLeft();});row.append(title,type,remove);box.append(row);
    }
    const copy=document.createElement('button');copy.type='button';copy.dataset.contentImportRun='';copy.textContent=advisor?.pendingImportRequest?'Повторить импорт':'Сохранить свои копии';copy.disabled=Boolean(advisor?.importing||!advisor?.pendingImportRequest&&!advisor?.importDraft?.length);copy.title='Оригиналы не изменяются. Копирование ещё не означает проверки качества или применения.';copy.addEventListener('click',()=>void startImport(data));box.append(copy);
    const history=document.createElement('button');history.type='button';history.textContent='Показать сохранённые копии';history.disabled=Boolean(data.importHistoryLoading);history.addEventListener('click',()=>void loadImportHistory(data));box.append(history);
    history.dataset.contentImportHistory='history';
    for(const item of data.importHistory?.operations||[]){const button=document.createElement('button');button.type='button';button.textContent=item.status==='cancelled'?'Копии отменённого импорта':'Сохранённый импорт';button.title=item.operationId;button.dataset.contentImportHistory=item.status==='cancelled'?'cancelled':'saved';button.addEventListener('click',()=>{tab='execution';void loadImported(data,item.operationId);});box.append(button);}
    if(data.importHistory?.nextCursor){const more=document.createElement('button');more.type='button';more.textContent='Ещё записи';more.dataset.contentImportHistory='moreHistory';more.disabled=Boolean(data.importHistoryLoading);more.addEventListener('click',()=>void loadImportHistory(data,data.importHistory.nextCursor));box.append(more);}
    appendContentAlert(box,data.importError);left.querySelector('.content-panel-scroll').append(box);
  }
  async function chooseImportFiles(data){
    if(!session.valid(data)||data.importPicking)return;const token=epoch;chatRole='advisor';remember();renderChatDraft();const channel=conversations.current;data.importPicking=true;
    try{const files=await window.desktopAPI.chooseFiles();if(!isCurrent(token)||!session.valid(data)||!conversations.valid(channel))return;if(!Array.isArray(files)||!files.length)return;
      if(channel.pendingImportRequest)throw contentError('unconfirmedImport','Повторите неподтверждённый импорт перед выбором новых файлов.');
      const selected=files.map(file=>{const ext=(file.name||'').split('.').pop().toLowerCase(),type=['png','jpg','jpeg','webp','gif','bmp'].includes(ext)?'image':['mp3','wav','ogg','flac','m4a'].includes(ext)?'audio':['mp4','webm','mov','mkv'].includes(ext)?'video':'text';if(typeof file.sourcePath!=='string')throw contentError('sourcePath','Файл не содержит native sourcePath.');return {sourcePath:file.sourcePath,title:file.name||'Материал',type};});
      if((channel.importDraft||[]).length+selected.length>100)throw contentError('importLimit','За один импорт выберите не более 100 файлов.');channel.importDraft=[...(channel.importDraft||[]),...selected];conversations.persist(channel);data.importError=null;data.importOpen=true;
    }catch(failure){if(session.valid(data))data.importError=failure;}finally{data.importPicking=false;if(session.valid(data)&&visible())renderLeft();}
  }
  async function startImport(data){
    if(!session.valid(data))return;const token=epoch;chatRole='advisor';remember();renderChatDraft();const channel=conversations.current;
    try{await conversations.refresh(channel);if(!isCurrent(token)||!session.valid(data)||!conversations.valid(channel))return;await conversations.importMaterials(channel);if(session.valid(data))data.importError=null;}
    catch(failure){if(session.valid(data))data.importError=failure;}finally{if(session.valid(data)&&visible())renderLeft();}
  }
  async function loadImportHistory(data,afterId=null){
    if(!session.valid(data)||data.importHistoryLoading)return;data.importHistoryLoading=true;
    try{const page=await api.read({type:'imported-history',taskId:data.taskId,afterId,limit:50},data.binding);if(!session.valid(data))return;if(page.projectId!==data.binding.projectId||page.taskId!==data.taskId)throw contentError('foreignHistory','История импорта относится к другой задаче.');const prior=afterId?data.importHistory?.operations||[]:[],seen=new Set(prior.map(op=>op.operationId));data.importHistory={...page,operations:[...prior,...page.operations.filter(op=>!seen.has(op.operationId))]};data.importError=null;}
    catch(failure){if(session.valid(data))data.importError=failure;}finally{data.importHistoryLoading=false;if(session.valid(data)&&visible())renderLeft();}
  }
  async function loadImported(data,operationId,offset=0){
    if(!session.valid(data)||data.importedLoading)return;data.importedLoading=true;
    try{const page=await api.read({type:'imported-page',taskId:data.taskId,operationId,offset,limit:50},data.binding);if(!session.valid(data))return;if(page.projectId!==data.binding.projectId||page.taskId!==data.taskId||page.operationId!==operationId)throw contentError('foreignCopies','Копии относятся к другой задаче.');data.imported=page;data.importError=null;}
    catch(failure){if(session.valid(data))data.importError=failure;}finally{data.importedLoading=false;if(session.valid(data)&&visible())renderRight();}
  }
  function mountMaterialPreviewNotes({frame,left,right},disposers){
    left.classList.add('content-preview-notes');right.classList.add('content-preview-notes');
    const fit=()=>{
      const layout=window.ContentDocumentLayout.fit({documentWidth:620,leftWidth:180,rightWidth:190},innerWidth);
      frame.style.setProperty('--content-document-width',layout.documentWidth+'px');
      for(const [side,panel]of [['left',left],['right',right]]){
        frame.style.setProperty('--content-'+side+'-width',layout[side+'Width']+'px');panel.hidden=!layout[side+'Open'];
      }
    };
    fit();window.addEventListener('resize',fit);
    return()=>{window.removeEventListener('resize',fit);for(const dispose of disposers)dispose?.();};
  }
  async function previewImported(data,index){
    const page=data.imported,ticket=window.ContentViewer.beginRequest();if(!page)return;
    try{const value=await api.read({type:'imported-page',taskId:data.taskId,operationId:page.operationId,resultHash:page.resultHash,index},data.binding);if(!session.valid(data)||!visible()||data.imported!==page)return;if(value.resultHash!==page.resultHash||!value.preview)throw contentError('copyChanged','Версия копии изменилась.');
      const item=page.items.find(item=>item.index===index);
      window.ContentViewer.openPreview(value.preview,{requestTicket:ticket,title:item?.title||'Своя копия',contentContext:{mount:context=>{
        const {left,right,card}=context,i18n=window.CanvasI18n;
        left.textContent='Ваш материал\n'+(item?.usage||'Назначение пока не задано');
        right.textContent='Формат прочитан. Качество ещё не проверено. Исходный проект не изменён.';
        return mountMaterialPreviewNotes(context,[
          i18n?.bind(left,item?.usage?'content.import.previewUsage':'content.import.previewNoUsage',{args:{usage:item?.usage}}),
          i18n?.bind(right,'content.import.previewStatus'),
          item?.title?undefined:i18n?.bind(card.querySelector('.content-viewer-title'),'content.import.previewTitle')
        ]);
      }}});
    }catch(failure){if(session.valid(data)){data.importError=failure;renderRight();}}
  }
  function renderImported(data,area){
    if(!data?.detail?.task)return;const op=conversations.current?.execution?.operation;
    if(['import','receive'].includes(op?.type)&&op.resultRef&&['completed','cancelled'].includes(op.status)&&data.imported?.operationId!==op.id&&!data.importedLoading&&!data.importError)void loadImported(data,op.id);
    if(op?.type==='receive'&&op.resultRef&&['completed','cancelled'].includes(op.status))void refreshReceivedTask(data,op.id);
    if(!data.imported){appendContentAlert(area,data.importError);return;}
    const i18n=window.CanvasI18n,box=document.createElement('section'),title=document.createElement('strong');
    const found=data.imported.items.some(item=>item.origin==='found');
    title.textContent=(found?'Полученные материалы · ':'Свои копии · ')+data.imported.total;
    box.append(title);area.append(box);
    i18n?.bind(title,found?'content.import.received':'content.import.copies',{args:{count:data.imported.total}});
    for(const item of data.imported.items){
      const external=item.source?.method==='link',row=document.createElement('div'),name=document.createElement('small'),open=document.createElement('button');
      row.dataset.contentImportedIndex=item.index;
      row.append(name,open);box.append(row);
      name.textContent=item.title+' · '+(types[item.type]||item.type)+' · '+(external?'Ссылка · доступность подтверждена':item.byteLength+' байт')+(item.origin==='found'?' · Найдено':' · Вы добавили');
      i18n?.bind(name,'content.import.row',{args:()=>({
        title:item.title,
        type:Object.hasOwn(types,item.type)?i18n.t('content.type.'+item.type):item.type,
        source:i18n.t(external?'content.import.link':item.byteLength===1&&i18n.getState().applied.locale!=='ru'?'content.import.byte':'content.import.bytes',{count:item.byteLength}),
        origin:i18n.t(item.origin==='found'?'content.import.found':'content.import.added')
      })});
      if(item.source?.url)name.title=item.source.url;
      open.type='button';open.textContent='Открыть';open.disabled=external||!['text','image'].includes(item.type);
      open.title=external?'Внешний просмотр и подключение ещё не реализованы':open.disabled?'Просмотр аудио/видео ещё не подключён':'Проверить формат и прочитать сохранённые байты';
      i18n?.bind(open,'content.import.open');
      i18n?.bind(open,external?'content.import.externalHelp':open.disabled?'content.import.mediaHelp':'content.import.openHelp',{attribute:'title'});
      open.addEventListener('click',()=>void previewImported(data,item.index));
      renderImportAssignments(data,item,row);
    }
    if(data.imported.nextOffset!==null){
      const more=document.createElement('button');more.type='button';more.textContent='Следующая порция';
      i18n?.bind(more,'content.import.nextPage');more.addEventListener('click',()=>void loadImported(data,data.imported.operationId,data.imported.nextOffset));box.append(more);
    }
    appendContentAlert(box,data.importError);
  }
  function renderPreparationControls(data,task){
    if(!data?.detail||!task)return;
    const editor=conversations.owners.get(conversations.key(data.binding,data.taskId,"editor")),op=conversations.current?.execution?.operation,busy=op&&!['completed','cancelled','failed'].includes(op.status),box=document.createElement("fieldset");box.innerHTML='<legend>Подготовка материалов</legend><textarea data-content-preparation-text rows="2" aria-label="Поручение подготовки" placeholder="Что подготовить по сохранённым поручениям"></textarea><button type="button" data-content-run-preparation>Подготовить</button>';
    box.querySelector("textarea").value=localStorage.getItem(preparationTextKey(data))||"";
    const button=box.querySelector("button");button.textContent=editor?.pendingPreparationRequest?"Повторить подготовку":"Подготовить";button.disabled=Boolean(editor?.preparing||!editor?.pendingPreparationRequest&&(!conversations.current?.execution?.operations?.prepare||busy||data.savingTask||data.pendingTaskRequest));button.title="Подготовка и независимая проверка; исходники пока не меняются";left.querySelector('.content-panel-scroll').append(box);
    const paired=document.createElement("button");paired.type="button";paired.dataset.contentRunPaired="";paired.textContent=editor?.pendingPreparationRequest?.type==="prepare-and-apply"?"Повторить запуск":"Подготовить и применить";paired.disabled=Boolean(editor?.preparing||editor?.pendingPreparationRequest?.type==="prepare"||!editor?.pendingPreparationRequest&&(!conversations.current?.execution?.operations?.["prepare-and-apply"]||busy||data.savingTask||data.pendingTaskRequest));paired.title="Сначала весь комплект и независимая проверка, затем ваше принятие, применение и отдельная проверка результата";box.append(paired);
    if(editor?.pendingPreparationRequest?.type==="prepare-and-apply")button.disabled=true;
    renderRequirementControls(data,task,box);
  }
  function renderImportAssignments(data,item,row){
    const i18n=window.CanvasI18n,task={...data.detail.task,...data.taskDraft},ref={operationId:data.imported.operationId,resultHash:data.imported.resultHash,index:item.index},key=ref.operationId+':'+item.index;data.importTargetDrafts||={};const draft=data.importTargetDrafts[key]||={target:'',text:''},target=document.createElement('select');target.dataset.contentImportTarget='';target.setAttribute('aria-label','Назначение '+item.title);
    row.append(target);i18n?.bind(target,'content.import.target',{attribute:'aria-label',args:{title:item.title}});
    const options=new Map([
      ['', {text:'Куда использовать',key:'content.import.chooseTarget'}],
      ['task', {text:'Вся задача',key:'content.target.task'}]
    ]);
    for(const group of task.groups){const title=group.title||group.id;options.set('group:'+group.id,{text:'Группа: '+title,key:'content.import.group',args:{title}});}
    for(const id of new Set([...task.selectedMaterialIds,...task.groups.flatMap(group=>group.materialIds||[])])){
      const title=data.materials.find(material=>material.materialId===id)?.title||id;options.set('material:'+id,{text:'Материал: '+title,key:'content.import.material',args:{title}});
    }
    for(const instruction of data.detail.instructions){
      if(instruction.scope.kind!=='new')continue;
      const title=instruction.scope.usage||instruction.id;options.set('new:'+instruction.id,{text:'Добавление: '+title,key:'content.import.addition',args:{title}});
    }
    for(const [value,caption]of options){
      const option=document.createElement('option');option.value=value;option.textContent=caption.text;
      target.append(option);i18n?.bind(option,caption.key,{args:caption.args});
    }
    if(!options.has(draft.target))draft.target='';
    target.value=draft.target;target.addEventListener('change',()=>{draft.target=target.value;assign.disabled=!draft.target||Boolean(data.savingTask||data.pendingTaskRequest||data.importAssignmentSaving);});
    const text=document.createElement('input');text.dataset.contentImportUsage='';text.maxLength=2048;text.setAttribute('aria-label','Как использовать '+item.title);text.placeholder='Как использовать';text.value=draft.text;text.addEventListener('input',()=>draft.text=text.value);
    row.append(text);
    i18n?.bind(text,'content.import.usageField',{attribute:'aria-label',args:{title:item.title}});
    i18n?.bind(text,'content.import.usage',{attribute:'placeholder'});
    const assign=document.createElement('button');assign.type='button';assign.dataset.contentImportAssign='';assign.textContent='Назначить';assign.disabled=!draft.target||Boolean(data.savingTask||data.pendingTaskRequest||data.importAssignmentSaving);assign.title='Сохранить назначение материала для этой задачи';assign.addEventListener('click',()=>void saveImportAssignment(data,ref,{target:draft.target,text:draft.text}));row.append(assign);
    i18n?.bind(assign,'content.import.assign');i18n?.bind(assign,'content.import.assignHelp',{attribute:'title'});
    for(const use of task.importAssignments||[]){
      if(use.importRef.operationId!==ref.operationId||use.importRef.resultHash!==ref.resultHash||use.importRef.index!==ref.index)continue;
      const line=document.createElement('div'),label=document.createElement('small'),remove=document.createElement('button');
      const scope=use.scope.kind==='task'?'task':use.scope.kind+':'+(use.scope.groupId||use.scope.materialId||use.scope.instructionId);
      const caption=options.get(scope)||{text:'Назначение требует обновления',key:'content.import.staleTarget'};
      const textNode=document.createTextNode(caption.text);
      line.append(label,remove);row.append(line);
      label.append(textNode,use.text?' · '+use.text:'');i18n?.bind(label,caption.key,{textNode,args:caption.args});
      remove.type='button';remove.textContent='×';remove.setAttribute('aria-label','Убрать назначение');i18n?.bind(remove,'content.import.removeAssignment',{attribute:'aria-label'});
      remove.disabled=Boolean(data.savingTask||data.pendingTaskRequest||data.importAssignmentSaving);remove.addEventListener('click',()=>void saveImportAssignment(data,ref,{removeId:use.id}));
    }
  }
  async function saveImportAssignment(data,ref,{target='',text='',removeId=null}){
    if(!session.valid(data)||data.savingTask||data.pendingTaskRequest||data.importAssignmentSaving||!removeId&&!target)return;
    data.importAssignmentSaving=true;const prior=data.detail.task.importAssignments||[],identity=values=>JSON.stringify(values.map(a=>[a.id,a.importRef.operationId,a.importRef.resultHash,a.importRef.index,a.scope.kind,a.scope.materialId||a.scope.groupId||a.scope.instructionId||'',a.text||'']));
    try{
      const detail=await api.read({type:'task',taskId:data.taskId},data.binding);if(!session.valid(data)||!visible())return;
      if(identity(detail.task.importAssignments||[])!==identity(prior))throw contentError('assignmentsChanged','Назначения изменились в другой операции. Черновик сохранён; обновите задачу.');
      if(data.savingTask||data.pendingTaskRequest)throw contentError('draftPending','Дождитесь подтверждения сохранения черновика.');
      // Native command capture updates task revision/currentOperationRef. Use
      // the addressed latest revision, without rewriting an unknown command
      // or erasing any newer local requirement/layout/chat draft.
      data.detail=detail;data.taskDraft||={};const current=data.taskDraft.importAssignments||detail.task.importAssignments||[];
      if(removeId)data.taskDraft.importAssignments=current.filter(a=>a.id!==removeId);
      else{if(current.length>=100)throw contentError('assignmentLimit','Не более 100 назначений в задаче.');const [kind,value]=target.split(':'),scope=kind==='task'?{kind}:kind==='group'?{kind,groupId:value}:kind==='material'?{kind,materialId:value}:{kind,instructionId:value};data.taskDraft.importAssignments=[...current,{id:id('content-import-use'),importRef:ref,scope,...(text?{text}:{})}];}
      persistTaskDraft(data);await saveTaskDraft(data);if(!data.pendingTaskRequest)data.importError=null;
    }catch(failure){if(session.valid(data))data.importError=failure;}
    finally{data.importAssignmentSaving=false;if(session.valid(data)&&visible())renderRight();}
  }
  function scopedRequirements(task,kind,targetId){
    if(kind==='task')return task.requirements;
    if(kind==='group')return task.groups.find(group=>group.id===targetId)?.requirements||{};
    return task.materialRequirements?.[targetId]||{};
  }
  function renderRequirementControls(data,task,box){
    const mode=document.createElement('select');mode.dataset.contentFixMode='';mode.setAttribute('aria-label','Исправление материалов');for(const [value,title]of [['collect','Сначала собрать замечания'],['immediate','Исправлять по мере проверки']]){const option=document.createElement('option');option.value=value;option.textContent=title;mode.append(option);}mode.value=task.settings.fixMode||'collect';mode.addEventListener('change',()=>{data.taskDraft||={};data.taskDraft.settings={...(data.taskDraft?.settings||data.detail.task.settings),fixMode:mode.value};persistTaskDraft(data);void saveTaskDraft(data);});box.insertBefore(mode,box.querySelector('[data-content-run-preparation]'));
    const details=document.createElement('details');details.open=Boolean(data.requirementsOpen);details.className='content-requirements';details.innerHTML='<summary>Требования и оформление</summary>';details.querySelector('summary').addEventListener('click',()=>{if(session.valid(data))data.requirementsOpen=!details.open;});details.addEventListener('toggle',()=>{if(details.isConnected&&session.valid(data))data.requirementsOpen=details.open;});
    const scope=document.createElement('select');scope.dataset.contentRequirementScope='';scope.setAttribute('aria-label','Область требований');const options=[['task','Вся задача'],...task.groups.map(g=>['group:'+g.id,'Группа: '+(g.title||g.id)]),...task.selectedMaterialIds.map(id=>['material:'+id,'Материал: '+(data.materials.find(m=>m.materialId===id)?.title||id)])];for(const [value,title]of options){const option=document.createElement('option');option.value=value;option.textContent=title;scope.append(option);}if(!options.some(([value])=>value===data.requirementsScope))data.requirementsScope='task';scope.value=data.requirementsScope;scope.addEventListener('change',()=>{data.requirementsScope=scope.value;renderLeft();});details.append(scope);
    const target=scopedRequirements(task,...data.requirementsScope.split(':')),text=target.text&&typeof target.text==='object'?target.text:target;
    const valueAt=(value,keys)=>keys.reduce((v,k)=>v?.[k],value);
    const edit=(keys,value)=>{
      if(!session.valid(data))return;
      // The sidebar adopts existing controls. Their listeners must resolve
      // the current scope, even when the visible input node didn't change.
      const [kind,targetId]=data.requirementsScope.split(':'),currentTask={...data.detail.task,...data.taskDraft};
      const updated=JSON.parse(JSON.stringify(scopedRequirements(currentTask,kind,targetId)));
      const root=updated.text&&typeof updated.text==='object'?updated.text:updated;
      let node=root;for(const key of keys.slice(0,-1)){if(!node[key]||typeof node[key]!=='object')node[key]={};node=node[key];}if(value===undefined)delete node[keys.at(-1)];else node[keys.at(-1)]=value;
      if(keys[0]==='length'&&keys.length>1&&value!==null&&value!==undefined&&!root.length.unit)root.length.unit=currentTask.requirements?.text?.length?.unit||currentTask.requirements?.length?.unit||'words';
      data.taskDraft||={};if(kind==='task')data.taskDraft.requirements=updated;else if(kind==='group')data.taskDraft.groups=currentTask.groups.map(g=>g.id===targetId?{...g,requirements:updated}:g);else data.taskDraft.materialRequirements={...(currentTask.materialRequirements||{}),[targetId]:updated};persistTaskDraft(data);void saveTaskDraft(data);};
    const grid=document.createElement('div');grid.className='content-requirements-grid';
    for(const [field,title]of [['language','Язык'],['style','Стиль'],['structure','Структура'],['typography.fontFamily','Шрифт'],['typography.fontSize','Размер шрифта'],['typography.color','Цвет текста'],['typography.lineHeight','Межстрочный интервал'],['typography.letterSpacing','Межбуквенный интервал']]){
      const keys=field.split('.'),label=document.createElement('label'),input=document.createElement('input'),clear=document.createElement('button');label.textContent=title;input.dataset.contentRequirement=field;input.setAttribute('aria-label',title);const value=valueAt(text,keys);label.toggleAttribute('data-content-requirement-unlimited',value===null);input.value=value===null||value===undefined?'':String(value);input.placeholder=value===null?'Без ограничения':'Наследовать';input.addEventListener('change',()=>edit(keys,input.value.trim()?input.value:undefined));clear.type='button';clear.textContent='×';clear.title='Снять ограничение: '+title;clear.setAttribute('aria-label',clear.title);clear.addEventListener('click',()=>edit(keys,null));label.append(input,clear);grid.append(label);
    }
    const length=document.createElement('div');length.className='content-requirement-length';const unit=document.createElement('select');unit.dataset.contentRequirement='length.unit';unit.setAttribute('aria-label','Единица объёма');for(const [value,title]of [['words','Слова'],['characters','Символы'],['paragraphs','Абзацы']]){const option=document.createElement('option');option.value=value;option.textContent=title;unit.append(option);}unit.value=text.length?.unit||task.requirements?.text?.length?.unit||task.requirements?.length?.unit||'words';unit.addEventListener('change',()=>edit(['length','unit'],unit.value));length.append(unit);
    for(const [key,title]of [['min','От'],['max','До']]){const input=document.createElement('input');input.type='number';input.min='0';input.step='1';input.dataset.contentRequirement='length.'+key;input.setAttribute('aria-label','Объём '+title.toLowerCase());input.placeholder=title;input.value=text.length?.[key]??'';input.addEventListener('change',()=>{if(input.value===''){edit(['length',key],undefined);return;}const value=Number(input.value);if(Number.isSafeInteger(value)&&value>=0)edit(['length',key],value);else{data.preparedError=Error('Объём задаётся целым неотрицательным числом.');renderRight();}});length.append(input);}const clear=document.createElement('button');clear.type='button';clear.textContent='×';clear.dataset.contentClearLength='';clear.setAttribute('aria-label','Снять ограничение объёма');clear.addEventListener('click',()=>edit(['length'],null));length.append(clear);details.append(length,grid);box.append(details);
  }
  async function readyContentTask(data,token){
    if(!data?.detail)return false;
    while(data.taskSaveInFlight)await data.taskSaveInFlight.catch(()=>{});
    if(!isCurrent(token)||session.current!==data)return false;
    if(!data.pendingTaskRequest&&!Object.keys(data.taskDraft||{}).length)return true;
    if(!error){
      error={key:"content.taskSettingsPending",message:"Настройки ещё не подтверждены. Повторите их сохранение."};
      renderLeft({taskSettingsOnly:true});
    }
    return false;
  }
  async function startPreparation(apply=false){
    const data=session.current,token=epoch,text=left.querySelector('[data-content-preparation-text]')?.value||"";if(!data?.detail)return;
    if(!await readyContentTask(data,token))return;
    chatRole="editor";remember();renderChatDraft();const channel=conversations.current;
    try{await conversations.refresh(channel);if(!isCurrent(token)||session.current!==data||!conversations.valid(channel))return;await conversations.prepare(text,channel,{apply});}
    catch(failure){if(isCurrent(token)&&session.current===data){error=taskError(failure,"taskStartFailure");renderLeft();}}
  }
  async function loadPrepared(data,operationId,offset=0){
    if(!session.valid(data)||data.preparedLoading)return;data.preparedLoading=true;
    try{const value=await api.read({type:'prepared-page',taskId:data.taskId,operationId,offset,limit:50},data.binding);
      if(!session.valid(data))return;if(value.projectId!==data.binding.projectId||value.taskId!==data.taskId||value.operationId!==operationId||value.materialsReviewed!==true||value.applied!==false)throw contentError('preparationUnconfirmed','Версия подготовки не подтверждена.');
      if(data.prepared?.resultHash!==value.resultHash){data.preparedSelection=new Set();data.acceptedAck=null;}data.prepared=value;data.preparedError=null;
    }catch(failure){if(session.valid(data))data.preparedError=failure;}
    finally{data.preparedLoading=false;if(session.valid(data)&&visible())renderRight();}
  }
  async function previewPrepared(data,jobId){
    const ticket=window.ContentViewer.beginRequest(),page=data.prepared;
    try{const value=await api.read({type:'prepared-page',taskId:data.taskId,operationId:page.operationId,jobId},data.binding);
      if(!session.valid(data)||!visible()||data.prepared!==page)return;
      if(value.resultHash!==page.resultHash||value.job.id!==jobId||value.applied!==false)throw contentError('preparationChanged','Подготовленная версия изменилась.');
      window.ContentViewer.openPreview(value.preview,{requestTicket:ticket,title:'Подготовленный материал',contentContext:{mount:context=>{
        const {left,right,card}=context,i18n=window.CanvasI18n,disposers=[];
        for(const [index,instruction]of value.job.instructions.entries()){
          const literal=instruction.mode==='literal',textNode=document.createTextNode((literal?'Точная замена: ':'Поручение: ')+instruction.text);
          if(index)left.append('\n\n');left.append(textNode);
          disposers.push(i18n?.bind(left,literal?'content.prepared.literal':'content.prepared.instruction',{textNode,args:{text:instruction.text}}));
        }
        const referenced=['external-link','owned-media-file'].includes(value.preview.kind),paired=value.operationType==='prepare-and-apply',fragment=value.job.scope?.kind==='fragment';
        const status=document.createTextNode(referenced?'Назначение подключения проверено. Содержимое и отображение ещё не проверены.':paired?'Подготовленная версия; применение показано во вкладке Выполнение.':'Материалы проверены. Исходник не изменён.');
        const scope=document.createTextNode(fragment?'Замена конкретного фрагмента.':'Весь назначенный материал.');
        right.append(status,' ',scope);
        disposers.push(i18n?.bind(right,referenced?'content.prepared.statusReference':paired?'content.prepared.statusPaired':'content.prepared.statusReviewed',{textNode:status}));
        disposers.push(i18n?.bind(right,fragment?'content.prepared.scopeFragment':'content.prepared.scopeWhole',{textNode:scope}));
        disposers.push(i18n?.bind(card.querySelector('.content-viewer-title'),'content.prepared.previewTitle'));
        return mountMaterialPreviewNotes(context,disposers);
      }}});
    }catch(failure){if(session.valid(data)){data.preparedError=failure;renderRight();}}
  }
  async function acceptPrepared(data){
    if(!session.valid(data)||!data.prepared)return;const token=epoch,jobIds=[...(data.preparedSelection||[])];chatRole='editor';remember();renderChatDraft();const channel=conversations.current;
    try{await conversations.refresh(channel);if(!isCurrent(token)||session.current!==data||!conversations.valid(channel))return;data.acceptedAck=await conversations.acceptPrepared(jobIds,channel);if(session.valid(data)&&visible())renderRight();}
    catch(failure){if(session.valid(data)){data.preparedError=failure;renderRight();}}
  }
  async function applyPrepared(data){
    if(!session.valid(data))return;const token=epoch;chatRole="editor";remember();renderChatDraft();const channel=conversations.current;
    try{await conversations.refresh(channel);if(!isCurrent(token)||session.current!==data||!conversations.valid(channel))return;await conversations.applyAccepted(channel);}
    catch(failure){if(session.valid(data)){data.preparedError=failure;renderRight();}}
  }
  function renderPrepared(data,area){
    if(!data)return;
    appendContentAlert(area,data.preparedError);
    const page=data.prepared;if(!page)return;
    const i18n=window.CanvasI18n,section=document.createElement('section'),head=document.createElement('strong');
    head.textContent='Подготовленный комплект · '+page.total;section.append(head);area.append(section);
    i18n?.bind(head,'content.prepared.heading',{args:{count:page.total}});
    for(const item of page.items){
      const row=document.createElement('div'),label=document.createElement('label'),check=document.createElement('input'),button=document.createElement('button');
      check.type='checkbox';check.checked=data.preparedSelection?.has(item.jobId)||false;check.dataset.contentPreparedJob=item.jobId;
      check.addEventListener('change',()=>{data.preparedSelection||=new Set();check.checked?data.preparedSelection.add(item.jobId):data.preparedSelection.delete(item.jobId);renderRight();});
      const textNode=document.createTextNode(' '+item.title+(item.scope==='fragment'?' · фрагмент':''));label.append(check,textNode);
      button.type='button';button.textContent='Просмотреть';button.dataset.contentPreparedPreview=item.jobId;
      button.addEventListener('click',()=>void previewPrepared(data,item.jobId));row.append(label,button);section.append(row);
      if(item.scope==='fragment')i18n?.bind(label,'content.prepared.fragmentLabel',{textNode,args:{title:item.title}});
      i18n?.bind(button,'content.prepared.preview');
    }
    if(page.offset>0||page.nextOffset!==null)for(const [offset,title,key]of [[Math.max(0,page.offset-50),'Назад','content.prepared.back'],[page.nextOffset,'Далее','content.prepared.next']]){
      const button=document.createElement('button');button.type='button';button.textContent=title;button.disabled=offset===null||offset===page.offset;button.addEventListener('click',()=>void loadPrepared(data,page.operationId,offset));section.append(button);i18n?.bind(button,key);
    }
    const editor=conversations.owners.get(conversations.key(data.binding,data.taskId,'editor')),accept=document.createElement('button');
    accept.type='button';accept.dataset.contentAcceptPrepared='';accept.textContent=editor?.pendingAcceptanceRequest?'Повторить принятие':'Принять выбранное';
    accept.disabled=Boolean(editor?.accepting||!editor?.pendingAcceptanceRequest&&!data.preparedSelection?.size);accept.addEventListener('click',()=>void acceptPrepared(data));section.append(accept);
    i18n?.bind(accept,editor?.pendingAcceptanceRequest?'content.prepared.retryAccept':'content.prepared.accept');
    if(data.acceptedAck||editor?.acceptanceConfirmation?.resultHash===page.resultHash){
      const paired=page.operationType==='prepare-and-apply',note=document.createElement('p');
      note.textContent=paired?'Версия принята. Продолжение применения учитывает все паузы; ход работы — во вкладке Выполнение.':'Версия принята. Применение не запускалось.';
      if(page.operationType==='prepare'){
        const apply=document.createElement('button'),op=conversations.current?.execution?.operation;
        apply.type='button';apply.textContent=editor?.pendingApplicationRequest?'Повторить применение':'Применить принятую версию';apply.dataset.contentApplyAccepted='';
        apply.disabled=Boolean(editor?.applying||!editor?.pendingApplicationRequest&&(!conversations.current?.execution?.operations?.apply||op&&!['completed','cancelled','failed'].includes(op.status)));apply.addEventListener('click',()=>void applyPrepared(data));section.append(apply);
        i18n?.bind(apply,editor?.pendingApplicationRequest?'content.prepared.retryApply':'content.prepared.apply');
      }
      section.append(note);i18n?.bind(note,paired?'content.prepared.acceptedPaired':'content.prepared.accepted');
    }
  }
  function renderAnalysisButton() {
    const button=left.querySelector("[data-content-run-analysis]"),data=session.current,channel=conversations.current;if(!button||!data)return;
    const analyst=conversations.owners.get(conversations.key(data.binding,data.taskId,"analyst")),pending=analyst?.pendingDiscoveryRequest,op=channel?.execution?.operation,types=(data.taskDraft?.settings||data.detail?.task.settings)?.analysisTypes||[];
    const evaluationButton=left.querySelector("[data-content-run-evaluation]"),settings=data.taskDraft?.settings||data.detail?.task.settings||{},evaluationPending=analyst?.pendingEvaluationRequest;
    const evaluationBusy=op&&!["completed","cancelled","failed"].includes(op.status);
    if(evaluationButton){evaluationButton.textContent=evaluationPending?"Повторить оценку":settings.evaluationScope==="materials"?"Оценить отобранное":"Оценить проект";evaluationButton.disabled=Boolean(analyst?.evaluating||!evaluationPending&&(!channel?.execution?.operations?.evaluate||!settings.analysisTypes?.length||!evaluationTitles[settings.evaluationKind]||evaluationBusy||settings.evaluationScope==="materials"&&!data.detail?.task.selectedMaterialIds?.length||data.savingTask||data.pendingTaskRequest));evaluationButton.title=settings.evaluationScope==="materials"?"Отдельная оценка подтверждённого отбора; каталог и исходники не изменяются":"Отдельная оценка проекта по выбранным видам; каталог и исходники не изменяются";}
    const available=channel?.execution?.operations?.discover===true,busy=op&&!['completed','cancelled','failed'].includes(op.status);
    button.textContent=pending?"Повторить анализ":"Анализировать";button.disabled=Boolean(analyst?.analyzing||!pending&&(!available||!types.length||busy||data.savingTask||data.pendingTaskRequest));button.title=pending?"Повтор использует прежнюю сохранённую команду":!available?"Подключение аналитика проверяется":busy?"Текущая операция ещё выполняется":!types.length?"Выберите виды содержимого":"Поиск по сохранённым настройкам; исходники не изменяются";
  localizeContent();
  }
  async function startAnalysis() {
    const data=session.current,token=epoch;if(!data?.detail)return;
    if(!await readyContentTask(data,token))return;
    chatRole="analyst";remember();renderChatDraft();const channel=conversations.current;
    try{await conversations.refresh(channel);if(!isCurrent(token)||session.current!==data||!conversations.valid(channel))return;await conversations.analyze(channel);}
    catch(failure){if(isCurrent(token)&&session.current===data){error=taskError(failure,"taskStartFailure");renderLeft();}}
  }
  async function startEvaluation(){
    const data=session.current,token=epoch;if(!data?.detail)return;
    if(!await readyContentTask(data,token))return;
    const settings=data.detail.task.settings;
    chatRole="analyst";remember();renderChatDraft();const channel=conversations.current;
    try{await conversations.refresh(channel);if(!isCurrent(token)||session.current!==data||!conversations.valid(channel))return;await conversations.evaluate({kind:settings.evaluationKind,criteria:settings.evaluationCriteria||"",scope:settings.evaluationScope||"project"},channel);}
    catch(failure){if(isCurrent(token)&&session.current===data){error=taskError(failure,"taskStartFailure");renderLeft();}}
  }
  const executionErrorKeys=new Map([
    ["CONTENT_PREPARATION_NO_PROGRESS\0The same unfinished work repeated without prepared-material progress; preserve it instead of starting an identical loop.","content.error.preparationUnchanged"],
    ["CONTENT_NATIVE_TERMINAL_REQUIRED\0Continuation needs a saved native terminal receipt.","content.error.receiptRequired"],
    ["CONTENT_NATIVE_RECEIPT_CHANGED\0Receipt address belongs to another invocation.","content.error.receiptAddressChanged"],
    ["CONTENT_NATIVE_RECEIPT_CHANGED\0Native reviewer receipt differs from its captured candidate input.","content.error.receiptReviewChanged"],
    ["CONTENT_NATIVE_RECEIPT_CHANGED\0Saved native receipt is missing, corrupt or belongs to another turn.","content.error.receiptMissingOrChanged"],
    ["CONTENT_NATIVE_RECEIPT_CHANGED\0Receipt has no exact terminal or proven pre-dispatch outcome.","content.error.receiptOutcomeUnconfirmed"]
  ]);
  function appendExecutionError(summary,failure,kind) {
    if(!failure)return;
    const note=document.createElement("p");
    note.setAttribute("role","alert");
    note.dataset.contentExecutionError=kind;
    note.textContent=failure.message;
    const provider=window.CanvasCodexErrors?.lookup({code:failure.code,userMessage:failure.message});
    const key=provider?.key||executionErrorKeys.get(failure.code+"\0"+failure.message);
    if(key)window.CanvasI18n?.bind(note,key,{args:provider?.args});
    summary.append(note);
  }
  function renderRight() {
    if (!visible()) return;
    const data = session.current;
    right.innerHTML = `<nav class="content-panel-tabs" aria-label="Информация Наполнения" data-i18n-aria-label="content.panelInformation">${[["execution", "Работа"], ["info", "Информация"], ["chats", "Чаты"]].map(([key, title]) => `<button type="button" data-content-tab="${key}" aria-pressed="${tab === key}"><span data-i18n-key="${key==='execution'?'nav.work':key==='chats'?'nav.chats':'content.tab.info'}">${title}</span></button>`).join("")}</nav><div class="content-panel-scroll">${tab === "execution" ? `${data?.error ? `<p role="alert">${esc(data.error.message)}</p><button data-content-more data-i18n-key="content.retryRead">Повторить чтение</button>` : ""}<p data-content-loaded-count>${data?.loaded ? `Загружено материалов: ${data.materials.length}${data.exhausted ? "" : " · есть следующая порция"}` : "Каталог ещё не загружен"}</p>${data?.coverage ? `<p class="content-muted" data-i18n-key="${data.coverage.partial || data.coverage.lastAnalysis?.semanticComplete===false ? "content.coverage.partial" : "content.coverage.reported"}">${data.coverage.partial || data.coverage.lastAnalysis?.semanticComplete===false ? "Анализ частичный" : "Охват указан анализатором"}</p>` : ""}${data?.saveError ? `<p role="alert" data-content-layout-error>Макет не сохранён: ${esc(data.saveError.message)}</p><button data-content-save-retry data-i18n-key="content.retryLayoutSave">Повторить сохранение</button>` : ""}` : tab === "chats" ? "<p class=\"content-muted\">Модельные каналы ещё не подключены.</p>" : `<p data-content-selected-count>Выбрано: ${layout?.selectedIds.length || 0}</p>${(data?.materials || []).filter(item => layout?.selectedIds.includes(item.materialId)).slice(0, 100).map(item => `<article class="content-info-material"><strong>${esc(item.title || item.materialId)}</strong><small${Object.hasOwn(types,item.type)?` data-i18n-key="content.materialType.${item.type}"`:""}>${esc(item.type || "")}</small>${(data.detail?.instructions || []).filter(instruction => instruction.scope.materialId === item.materialId || instruction.scope.kind === "group" && data.detail.task.groups.some(group => group.id === instruction.scope.groupId && group.materialIds?.includes(item.materialId))).map(instruction => `<p>${esc(instruction.text)}</p>`).join("")}</article>`).join("")}`}</div>`;
    window.SidebarPanels.rightHeader(right,{tabs:'.content-panel-tabs'});
    enhanceInfoLinks();
    appendContentAlert(right.querySelector(".content-panel-scroll"),data?.evaluationError);
    const execution=conversations.current?.execution,channel=conversations.current;
    if(tab==="execution" && execution){
      const area=right.querySelector(".content-panel-scroll"),op=execution.operation,job=execution.job;
      const i18n=window.CanvasI18n;
      const status={created:"Создано",waiting:"Ожидание",running:"Выполняется",paused:"Пауза",unknown:"Результат неизвестен",completed:"Завершено",cancelled:"Отменено",failed:"Ошибка"};
      const summary=document.createElement("section");summary.className="content-execution-summary";
      summary.innerHTML=`<strong data-content-execution-status>${esc(status[op?.status]||"Нет операции")}</strong>${job?`<p data-content-queue-status>Очередь: ${esc(job.state)}</p>`:""}${op?.turn?`<p data-content-turn>${esc(roleTitles[op.turn.role]||op.turn.role)} · ход ${op.turn.sequence}</p>`:""}`;
      appendExecutionError(summary,op?.lastError,"operation");
      appendExecutionError(summary,execution.receiptError,"receipt");
      if(execution.evidence)summary.insertAdjacentHTML("beforeend",`<p data-content-actual-model>Фактически: ${esc(execution.evidence.modelId||"модель не указана")} · ${esc(execution.evidence.reasoningEffort||"effort не указан")}</p>`);
      area.prepend(summary);
      if(job)i18n?.bind(summary.querySelector('[data-content-queue-status]'),'content.queueStatus',{args:()=>({state:
        i18n.getState().applied.locale!=='ru'&&Object.hasOwn(queueStates,job.state)?i18n.t('cc.contentCenter.states.'+queueStates[job.state]):job.state
      })});
      if(op?.turn)i18n?.bind(summary.querySelector('[data-content-turn]'),'content.currentTurn',{args:()=>({
        role:Object.hasOwn(roleTitles,op.turn.role)?i18n.t('content.role.'+op.turn.role):op.turn.role,sequence:op.turn.sequence
      })});
      if(execution.evidence)i18n?.bind(summary.querySelector('[data-content-actual-model]'),'content.actualModel',{args:()=>({
        model:execution.evidence.modelId||i18n.t('content.modelUnavailable'),effort:execution.evidence.reasoningEffort||i18n.t('content.effortUnavailable')
      })});
      if(job&&!['completed','cancelled','error'].includes(job.state))for(const [type,title] of [["pause","Пауза"],["resume","Продолжить"],["cancel","Отменить"]]){
        const button=document.createElement("button");button.type="button";button.textContent=title;
        button.addEventListener("click",()=>{const bound={...channel.binding};button.disabled=true;void api.control({type,taskId:channel.taskId,operationId:op.id,jobId:job.jobId},bound).then(()=>conversations.refresh(channel)).catch(failure=>{channel.error=failure;if(conversations.valid(channel))renderChatDraft();}).finally(()=>{if(button.isConnected)button.disabled=false;});});summary.append(button);
        i18n?.bind(button,type==='cancel'?'content.cancelExecution':'action.'+type);
      }
      renderPrepared(data,area);
      renderImported(data,area);
      appendExecutionError(summary,execution.liveError,"live");
      if(execution.executor?.available){
        const native=document.createElement('section'),run=execution.executor.currentRun;
        native.dataset.contentNativeExecution='';
        native.innerHTML=`<strong>Дочернее Внедрение · ${esc(run.status)}</strong><p>${esc(run.stage)} · выполнено заданий: ${esc(run.progress.completedExecutionJobs)} · проверок: ${esc(run.progress.completedChecks)}</p>`;
        summary.append(native);
        const caption=value=>{
          const key=window.ProjectUILabels?.valueKey(value);
          return key&&i18n.getState().applied.locale!=='ru'?i18n.t(key):value;
        };
        i18n?.bind(native.querySelector('strong'),'content.child.title',{args:()=>({status:caption(run.status)})});
        i18n?.bind(native.querySelector('p'),'content.child.progress',{args:()=>({stage:caption(run.stage),jobs:run.progress.completedExecutionJobs,checks:run.progress.completedChecks})});
      }
      else if(execution.executor?.error){const note=document.createElement('p');note.setAttribute('role','alert');note.textContent=execution.executor.reason;summary.append(note);}
      const nativeProgress=execution.executor?.live?.available?execution.executor.live.messages:execution.executor?.available&&op?.turn?.role!=="implementation-reviewer"?execution.executor.messages:null;
      const publicProgress=nativeProgress|| (execution.live?.available?execution.live.messages:execution.evidence?.publicMessages||[]);
      if(execution.live?.available || publicProgress.length){
        const progress=document.createElement("section"),select=document.createElement("select");select.setAttribute("aria-label","Фильтр текущих действий");select.dataset.contentProgressFilter='';
        for(const [key,title] of [["all","Все действия"],["commentary","Сообщения работника"],["activity","Инструменты"],["answer","Текущий ответ"]]){const option=document.createElement("option");option.value=key;option.textContent=title;select.append(option);}select.value=progressFilter;
        select.addEventListener("change",()=>{progressFilter=select.value;renderRight();});progress.append(select);summary.append(progress);
        i18n?.bind(select,'content.progress.filter',{attribute:'aria-label'});
        for(const option of select.options)i18n?.bind(option,'content.progress.'+option.value);
        for(const m of publicProgress.filter(m=>progressFilter==="all"||m.kind===progressFilter)){
          const line=document.createElement("p");line.className="content-channel-message";line.style.whiteSpace="pre-wrap";line.textContent=m.text;progress.append(line);
          const tool=savedToolCaption(m);if(tool)i18n?.bind(line,'content.progress.tool.'+tool.status,{args:{tool:tool.tool}});
        }
        if(execution.live?.partial || execution.evidence?.partial){const note=document.createElement("small");note.textContent="Показана часть сообщений. Полная квитанция сохраняется у операции.";progress.append(note);i18n?.bind(note,'content.progress.partial');}
      }
    }
    if(tab==="chats"){
      const area=right.querySelector(".content-panel-scroll");area.replaceChildren();
      for(const role of window.ContentConversationSession.roles){const value=execution?.channels.find(c=>c.role===role),button=document.createElement("button");button.type="button";button.dataset.contentChannel=role;button.textContent=`${roleTitles[role]} · ${value?.total||0}`;button.setAttribute("aria-pressed",String(chatRole===role));area.append(button);}
      const note=document.createElement("p");note.className="content-muted";note.dataset.contentChannelsHelp="";note.textContent="Собственные каналы ролей и реальные ходы связанного дочернего Внедрения.";area.append(note);
    }
    localizeContent();
  }
  function enhanceInfoLinks() {
    if (tab !== "info") return;
    const data = session.current, items = (data?.materials || []).filter(item => layout?.selectedIds.includes(item.materialId)).slice(0,100);
    [...right.querySelectorAll(".content-info-material")].forEach((node,index) => {
      const item = items[index]; if (!item) return;
      const open = document.createElement("button"); open.type = "button"; open.dataset.contentOpenMaterial="";open.textContent = "Открыть материал"; open.addEventListener("click",()=>void openMaterial(item.materialId)); node.append(open);
      const instructions = (data.detail?.instructions || []).filter(value => value.scope.materialId === item.materialId || value.scope.kind === "group" && data.detail.task.groups.some(group => group.id === value.scope.groupId && group.materialIds?.includes(item.materialId)));
      [...node.querySelectorAll("p")].forEach((line,offset) => {const instruction=instructions[offset]; if (!instruction) return; const jump=document.createElement("button");jump.type="button";jump.dataset.contentGoInstruction="";jump.textContent="К поручению";jump.addEventListener("click",()=>void openMaterial(item.materialId,instruction.scope));line.append(jump);});
    });
  }
  function render() {
    if (!visible()) return;
    renderLeft(); renderRight(); renderCanvas();
    renderChatDraft();
  }
  function chatDraftKey(data) {return conversations.key(data.binding,data.taskId,chatRole);}
  function mountSharedChat(channel){
    const form=chat.querySelector('[data-content-composer]');if(!form||!window.SharedChatView)return;
    const current=window.SharedChatView.get(form),nav=chat.querySelector('.content-channel-switches');
    const attach=current?.tools.querySelector('.shared-chat-attach')||document.createElement('button');attach.type='button';attach.title='Добавить материалы через импорт Ассистента';attach.setAttribute('aria-label',attach.title);attach.disabled=channel.role==='executor';
    attach.dataset.contentChatAttach='';attach.onclick=()=>{if(conversations.valid(channel))void chooseImportFiles(session.current);};
    const select=document.createElement('select');select.setAttribute('aria-label','Задача Наполнения');
    for(const task of overview)select.add(new Option(task.title||'Без названия',task.id,false,task.id===taskId));
    if(!overview.some(task=>task.id===taskId))select.add(new Option(session.current.detail?.task?.title||'Текущая задача',taskId,true,true));
    select.dataset.contentChatTask='';select.onchange=()=>{if(conversations.valid(channel)){localLayout();void openTask(select.value);}};
    const create=document.createElement('button');create.type='button';create.textContent='＋';create.title='Новая задача Наполнения';create.setAttribute('aria-label',create.title);create.onclick=()=>{if(conversations.valid(channel)){const input=left.querySelector('[data-content-create] [name="title"]');input?.focus();}};
    create.dataset.contentChatCreate='';const send=form.querySelector('[type="submit"]');send.dataset.i18nSendKey='action.send';send.dataset.i18nSendKind='send';
    window.SharedChatView.mount({root:chat,bounds:chat,history:chat.querySelector('.content-channel-history'),form,input:form.querySelector('textarea'),key:channel.key,kind:'project-content',execution:executionView(),onExecution:executionCommand,roles:nav?[...nav.children]:[...current.roles.children],attach,enableVoice:true,send,materials:form.querySelector('.content-draft-attachments'),footerLeft:[select,create],onEnter:()=>form.requestSubmit()});
    nav?.remove();chat.querySelector('.content-chat-shell').classList.add('shared-chat-shell');chat.querySelector('.content-channel-history').classList.add('shared-chat-history');
    localizeContent();
  }
  function chatMessageMarkup(message,channel){
    const own=message.speaker==='user',role=own?'content.chat.you':'content.role.'+channel.role;
    const delivery=message.state==='delivered'&&message.nativeReceived?['delivered','Доставлено в чат']:message.state==='sending'?['sending','Доставка не подтверждена']:['queued','Ожидает отправки'];
    const pending=message.historyPending&&!message.text;
    const text=message.presentation?.source==='saved-native-structured-output'?message.presentation.text:channel.execution?.evidence?.presentation?.messageId===message.id?channel.execution.evidence.presentation.text:message.text;
    const tool=pending?null:savedToolCaption(message);
    const bodyMarker=pending?' data-i18n-key="content.chat.pendingText"':tool?` data-content-tool-status="${tool.status}" data-content-tool-name="${esc(tool.tool)}"`:'';
    return `<article class="content-channel-message" data-message-role="${own?'user':'assistant'}"><small><span data-i18n-key="${esc(role)}">${esc(own?'Вы':roleTitles[channel.role])}</span>${message.nativeMailbox?` · <span data-i18n-key="content.chat.delivery.${delivery[0]}">${delivery[1]}</span>`:''}</small><div${bodyMarker}>${pending?'Текст сообщения ещё подгружается из рабочего чата.':esc(text)}</div></article>`;
  }
  function renderChatDraft() {
    const data = session.current; if (!data) {window.SharedChatView?.loading(chat,{kind:'project-content',pending:loading,message:loading?'Загрузка чата…':'Создайте или выберите задачу слева.'});localizeContent();return;}
    let channel=conversations.current;
    if(!channel || channel.taskId!==data.taskId || channel.role!==chatRole || channel.binding.projectId!==data.binding.projectId || channel.binding.contextEpoch!==data.binding.contextEpoch){conversations.open(data.binding,data.taskId,chatRole);return;}
    const key=channel.key;data.chatDraft=channel.draft;
    const previous=chat.querySelector("form");
    if(previous?.dataset.contentComposer!==key){
      const oldHistory=chat.querySelector(".content-channel-history");if(oldHistory && previous){const prior=conversations.owners.get(previous.dataset.contentComposer);if(prior)prior.scrollTop=oldHistory.scrollTop;}
      chat.innerHTML=`<div class="content-chat-shell"><div class="content-channel-history" aria-live="polite"></div><nav class="content-channel-switches" aria-label="Каналы Наполнения">${Object.entries(roleTitles).map(([role,title])=>`<button type="button" data-content-channel="${role}">${title}</button>`).join("")}</nav><p class="content-chat-notice content-muted"></p><form class="codex-composer" data-content-composer="${esc(key)}"><div class="content-draft-attachments"></div><textarea aria-label="Обсуждение материалов">${esc(channel.draft.text)}</textarea><button type="submit" aria-label="Отправить обсуждение">↑</button></form></div>`;
      chat.querySelector("textarea").addEventListener("input",event=>{if(!conversations.valid(channel))return;conversations.edit({text:event.target.value},channel);});
      chat.querySelector("form").addEventListener("submit",event=>{event.preventDefault();if(conversations.valid(channel))void conversations.send(channel).catch(()=>{});});
    }
    const history=chat.querySelector(".content-channel-history"),scroll=history.scrollTop||channel.scrollTop||0;
    const messages=(channel.history?.messages||[]).filter(m=>messageFilter==="all"||m.speaker===messageFilter);
    const live=channel.role==='executor'?(channel.history?.live?.messages||[]):channel.execution?.operation?.turn?.role===channel.role && channel.execution.live?.available?channel.execution.live.messages:[];
    const historyMarkup=`<select data-content-message-filter aria-label="Фильтр сообщений"><option value="all">Все сообщения</option><option value="user">Мои сообщения</option><option value="assistant">Ответы работника</option><option value="system">Служебные</option></select>${channel.history?.beforeId?'<button type="button" data-content-older>Ранее</button>':""}${messages.map(message=>chatMessageMarkup(message,channel)).join("")}${["all","assistant"].includes(messageFilter)?live.map(m=>`<article class="content-channel-message" data-content-live><small><span data-i18n-key="content.role.${channel.role}">${esc(roleTitles[channel.role])}</span> · <span data-i18n-key="content.chat.active">выполняется</span></small><div>${esc(m.text)}</div></article>`).join(""):""}${!channel.history?'<p class="content-muted" data-content-history-empty>Загрузка канала…</p>':!channel.history.total?'<p class="content-muted" data-content-history-empty>Сообщений пока нет.</p>':""}`;
    if(window.SharedChatView?.renderHistory)window.SharedChatView.renderHistory(history,historyMarkup);else history.innerHTML=historyMarkup;
    history.querySelector("select").value=messageFilter;history.scrollTop=scroll;
    chat.querySelectorAll("[data-content-channel]").forEach(button=>button.setAttribute("aria-pressed",String(button.dataset.contentChannel===chatRole)));
    const busy=channel.execution?.operation && !["completed","cancelled","failed"].includes(channel.execution.operation.status);
    const supported=channel.execution?.channels.some(c=>c.role===channel.role&&c.sendSupported);
    chat.querySelector("button[type=submit]").disabled=Boolean(channel.sending || !supported);
    if(channel.role==='executor'){chat.querySelector('textarea').readOnly=true;chat.querySelector('.content-chat-notice').textContent=channel.error?.message||channel.history?.reason||'Просмотр реальных ходов дочернего Внедрения. Поручения задаются через принимаемый комплект.';}
    else chat.querySelector('textarea').readOnly=false;
    if(channel.role!=='executor')chat.querySelector(".content-chat-notice").textContent=channel.error?.message|| (channel.pendingRequest?"Отправка не подтверждена. Повтор использует прежнюю команду.":busy?"Сообщение сохранится и поступит в текущий чат при доступном выполнении.":supported?channel.draft.attachments?.some(ref=>ref.scope?.kind==="material")?"Прикреплены ссылки; весь документ пока не передаётся модели.":"Обсуждение без изменения исходного проекта.":"Отправка этого работника ещё не подключена.");
    const textarea=chat.querySelector("textarea");if(textarea.value!==channel.draft.text)textarea.value=channel.draft.text;
    renderDraftAttachments();
    mountSharedChat(channel);
  }
  function persistChatDraft(data) {if(data===session.current && conversations.current)conversations.persist(conversations.current);}
  function renderDraftAttachments() {
    const data = session.current, list = chat.querySelector(".content-draft-attachments"); if (!data || !list) return;
    list.innerHTML = (data.chatDraft?.attachments || []).map((ref,index) => `<button type="button" data-content-draft-reference="${index}" title="Вернуться к документу" data-i18n-title="content.chat.returnToDocument">${esc(ref.title)}${ref.scope.kind === "fragment" ? '<span data-i18n-key="content.chat.fragment"> · фрагмент</span>' : ""}</button><button type="button" data-content-draft-remove="${index}" aria-label="Убрать ссылку" data-i18n-aria-label="content.chat.removeReference">×</button>`).join("");
    window.CanvasI18n?.bindMarked(list);
  }
  async function openMaterial(materialId, focusScope = null) {
    const data = session.current, address = session.address(materialId), token = epoch;
    if (!address || !window.ContentDocumentWorkbench) return;
    try {
      while (data.taskSaveInFlight) await data.taskSaveInFlight;
      if (!isCurrent(token) || session.current !== data) return;
      if (data.pendingTaskRequest) throw Error("Настройки задачи ещё не подтверждены. Повторите их сохранение перед открытием поручений.");
      await window.ContentDocumentWorkbench.open({api, address, focusScope, binding:{...data.binding}, isCurrent:() => isCurrent(token) && session.current === data,
        onDetail:detail => {if (session.current === data && isCurrent(token)) {data.detail = detail; renderRight(); renderCanvas();}},
        onDiscuss:reference => {if (session.current !== data || !isCurrent(token)) return; chatRole="advisor";remember();renderChatDraft(); data.chatDraft.attachments ||= []; if (!data.chatDraft.attachments.some(item => JSON.stringify(item) === JSON.stringify(reference))) data.chatDraft.attachments.push(reference); persistChatDraft(data); renderDraftAttachments();}});
    } catch (failure) {if (isCurrent(token) && session.current === data) {data.error = failure; renderRight();}}
  }
  chat.addEventListener("click", event => {
    if (!visible() || !session.current) return;
    const next=event.target.closest("[data-content-channel]");if(next){chatRole=next.dataset.contentChannel;remember();renderChatDraft();renderRight();return;}
    if(event.target.closest("[data-content-older]")){void conversations.older();return;}
    const open = event.target.closest("[data-content-draft-reference]"), remove = event.target.closest("[data-content-draft-remove]");
    if (open) {const reference = session.current.chatDraft.attachments[Number(open.dataset.contentDraftReference)]; void openMaterial(reference.materialId,reference.scope);}
    if (remove) {session.current.chatDraft.attachments.splice(Number(remove.dataset.contentDraftRemove),1); persistChatDraft(session.current); renderDraftAttachments();}
  });
  chat.addEventListener("change",event=>{if(visible()&&event.target.matches("[data-content-message-filter]")){messageFilter=event.target.value;renderChatDraft();}});
  function renderCanvas() {
    if (!visible()) return;
    if (!layout || !session.current?.detail) {canvas.innerHTML = `<p class="content-empty">${taskId ? "Загрузка материалов…" : "Создайте задачу или выберите существующую."}</p>`;localizeContentCanvas(); return;}
    const data = session.current;
    canvas.innerHTML = `<nav class="content-overlay-toolbar" aria-label="Представление материалов"><select data-content-choice="set" aria-label="Набор">${options(view.SETS, layout.set)}</select><select data-content-choice="grouping" aria-label="Группировка">${options(view.GROUPINGS, layout.grouping)}</select><select data-content-choice="view" aria-label="Вид">${options(view.VIEWS, layout.view)}</select><input data-content-search aria-label="Поиск материалов" placeholder="Поиск" value="${esc(layout.query)}"><button type="button" data-content-instructions aria-label="Показывать поручения на карточках" title="Показывать поручения" aria-pressed="${layout.showInstructions}">≡</button>${!data.exhausted ? `<button type="button" data-content-more${data.loading ? " disabled" : ""}>${data.loading ? "Загрузка…" : "Ещё"}</button>` : ""}<button type="button" data-content-add-selection${layout.selectedIds.length ? "" : " disabled"}>В отобранное</button></nav><div class="content-plane"></div>`;
    const filter = document.createElement("details"); filter.className = "content-type-filter";
    filter.innerHTML = `<summary title="Фильтровать найденные материалы">Типы${layout.filterTypes.length ? ` · ${layout.filterTypes.length}` : ""}</summary><div>${Object.entries(types).map(([key, title]) => `<label><input type="checkbox" data-content-filter="${key}"${layout.filterTypes.includes(key) ? " checked" : ""}>${title}</label>`).join("")}</div>`;
    canvas.querySelector("[data-content-search]").after(filter);
    const plane = canvas.querySelector(".content-plane");
    plane.style.transform = `translate(${layout.viewport.x}px,${layout.viewport.y}px) scale(${layout.viewport.zoom})`;
    document.getElementById("zoomLabel").textContent=Math.round(layout.viewport.zoom*100)+"%";
    for (const group of layout.groups) {
      const element = document.createElement("section"); element.className = "code-map-folder-area content-group"; element.dataset.contentGroup = group.id;
      Object.assign(element.style, {left: `${group.x}px`, top: `${group.y}px`, width: `${group.width}px`, height: `${group.height}px`});
      const path = group.path || "", crumbs = ["", ...path.split("/").filter(Boolean).map((_part, index, parts) => parts.slice(0, index + 1).join("/"))];
      element.innerHTML = `<header class="code-map-folder-area-head content-group-head"><span>${crumbs.map(value => `<button type="button" data-content-path="${esc(value)}">${esc(value.split("/").at(-1) || "Все материалы")}</button>`).join(" › ")}</span>${group.id !== "main" ? "<button type=\"button\" data-content-close-group aria-label=\"Закрыть группу\">×</button>" : ""}</header><div class="content-group-body"></div>${["e", "s", "w", "n", "se"].map(handle => `<span class="content-group-resize content-resize-${handle}" data-content-resize="${handle}"></span>`).join("")}`;
      plane.append(element); const body = element.querySelector(".content-group-body"); body.scrollTop = group.scrollTop || 0;
      const items = view.project({materials: data.materials, task: {...data.detail.task, ...data.taskDraft}, instructions: data.detail.instructions, set: layout.set, grouping: group.grouping || layout.grouping, path, query: layout.query, types: layout.filterTypes});
      if(group.id==="main"&&!path&&data.evaluation?.wholeConfirmed){
        const {operationId,report}=data.evaluation,evaluationKind=report.request.kind;
        items.unshift({kind:"report",id:operationId,evaluationKind,title:`Отчёт · ${evaluationTitles[evaluationKind]}`,preview:report.text});
      }
      const paint = () => paintGroup(body, group, items);
      paint(); body.scrollTop = group.scrollTop || 0;
      body.addEventListener("scroll", () => {group.scrollTop = body.scrollTop; paint(); changed();});
    }
    localizeContentCanvas();
  }
  function paintGroup(body, group, items) {
    const isTable = layout.view === "table", isList = layout.view === "list", card = isTable ? {width: Math.max(300, group.width - 24), height: 32} : isList ? {width: 200, height: 28} : view.CARDS[layout.view];
    const geometry = window.CanvasFolderLayout.grid(items.length, {width: group.width, height: group.height - 34, card, padding: 10, gapX: 10, gapY: isTable || isList ? 3 : 10, header: isTable ? 26 : 0});
    const {start, end} = geometry.visible(group.scrollTop || 0), inner = document.createElement("div"); inner.className = `content-group-inner view-${layout.view}`;
    inner.style.height = `${geometry.requiredHeight}px`; inner.style.minWidth = `${geometry.requiredWidth}px`;
    if (isTable) inner.innerHTML = "<div class=\"content-table-header\"><span>Название</span><span>Тип</span><span>Объём</span><span>Поручения</span></div>";
    for (let index = start; index < end; index += 1) {
      const item = items[index], position = geometry.point(index), node = document.createElement("article");
      node.className = `node code-map-node content-card${layout.selectedIds.includes(item.id) ? " selected" : ""}`; node.dataset.contentItem = item.id;
      node.dataset.contentKind = item.kind; if (item.kind === "folder") node.dataset.contentFolder = item.path; else if(item.kind==="material")node.dataset.contentMaterial = item.id; else node.dataset.contentEvaluationReport=item.id;
      Object.assign(node.style, {left: `${position.x}px`, top: `${position.y}px`, width: `${card.width}px`, height: `${card.height}px`});
      const planned = item.instructionIds || [], instructionText = planned.map(value => session.current.detail.instructions.find(instruction => instruction.id === value)?.text).filter(Boolean).join(" · ");
      cardPresentation.set(node,{title:item.title,kind:item.kind,evaluationKind:item.evaluationKind,materialType:item.material?.type,table:isTable,noInstructions:Boolean(layout.showInstructions&&!instructionText),folderCount:!layout.showInstructions&&item.kind==='folder'?item.count:null,inSelection:item.kind==='material'&&chosen.includes(item.id)});
      node.innerHTML = `<div class="node-head"><input type="checkbox" data-content-check aria-label="Выбрать ${esc(item.title)}"${item.kind==="report"?" disabled":""}${layout.selectedIds.includes(item.id) ? " checked" : ""}><button type="button" data-content-open title="${esc(item.title)}">${item.kind === "folder" ? "▣ " : ""}${esc(item.title)}</button>${item.kind === "folder" ? `<button type="button" data-content-popout title="Открыть отдельную группу">↗</button>` : ""}</div>${isTable ? `<span>${esc(item.kind==="report"?"Отчёт":item.material?.type || "Папка")}</span><span>${esc(item.material?.length?.value ?? item.material?.wordCount ?? "")}</span><span>${planned.length || ""}</span>` : isList ? "" : `<div class="node-body">${esc(layout.showInstructions ? instructionText || "Нет поручений" : item.kind === "folder" ? `${item.count} материалов` : item.preview || item.material?.preview || "")}<small>${item.kind === "material" && chosen.includes(item.id) ? "В отобранном" : ""}</small></div>`}`;
      if (item.kind === "folder") {
        const count = item.materialIds.filter(id => layout.selectedIds.includes(id)).length, all = count === item.materialIds.length && count > 0;
        const checkbox = node.querySelector("[data-content-check]"); checkbox.checked = all; checkbox.indeterminate = count > 0 && !all;
        node.classList.toggle("selected", all);
      }
      inner.append(node);
    }
    if (!items.length) {inner.textContent = session.current.loaded ? "В этой области нет загруженных материалов." : "Загрузка…";inner.dataset.contentEmpty=session.current.loaded?'loaded':'loading';}
    body.replaceChildren(inner);
    localizeContentCanvas(body);
  }
  function toggleItem(node, event) {
    if(node.dataset.contentEvaluationReport)return;
    const group = layout.groups.find(value => value.id === node.closest("[data-content-group]")?.dataset.contentGroup);
    const item = node.dataset.contentMaterial ? [node.dataset.contentMaterial] : view.project({materials: session.current.materials, task: session.current.detail.task, instructions: session.current.detail.instructions, grouping: group?.grouping || layout.grouping, path: group?.path || ""}).find(item => item.id === node.dataset.contentItem)?.materialIds || [];
    const toggle = event.ctrlKey || event.metaKey || event.target.matches("input");
    layout.selectedIds = node.dataset.contentFolder && toggle ? view.selectGroup(layout.selectedIds, item) : view.select(layout.selectedIds, item, {toggle, additive: event.shiftKey}); changed(); renderRight(); renderCanvas();
  }
  function retryRead() {return session.current?.detail ? session.loadMore() : openTask(taskId);}
  canvas.addEventListener("click", event => {
    if (!visible() || !layout) return;
    const group = layout.groups.find(value => value.id === event.target.closest("[data-content-group]")?.dataset.contentGroup), card = event.target.closest("[data-content-item]");
    if (event.target.closest("[data-content-more]")) {void retryRead(); return;}
    if (event.target.closest("[data-content-instructions]")) {layout.showInstructions = !layout.showInstructions; changed(); renderCanvas(); return;}
    if (event.target.closest("[data-content-add-selection]")) {void addSelection(); return;}
    if (group && event.target.closest("[data-content-close-group]")) {layout.groups = layout.groups.filter(value => value !== group || value.id === "main"); changed(); renderCanvas(); return;}
    if (group && event.target.closest("[data-content-path]")) {group.path = event.target.closest("[data-content-path]").dataset.contentPath; group.scrollTop = 0; changed(); renderCanvas(); return;}
    if (!card) return;
    if(card.dataset.contentEvaluationReport){if(event.target.closest("[data-content-open]"))openEvaluation();return;}
    if (event.target.closest("[data-content-popout]")) {layout.groups.push({...group, id: id("group"), path: card.dataset.contentFolder, x: group.x + group.width + 24, y: group.y + 36, scrollTop: 0}); changed(); renderCanvas(); return;}
    if (card.dataset.contentFolder && event.target.closest("[data-content-open]") && !event.ctrlKey && !event.metaKey) {group.path = card.dataset.contentFolder; group.scrollTop = 0; changed(); renderCanvas(); return;}
    if (card.dataset.contentMaterial && event.target.closest("[data-content-open]") && !event.ctrlKey && !event.metaKey) {void openMaterial(card.dataset.contentMaterial); return;}
    toggleItem(card, event);
  });
  canvas.addEventListener("change", event => {
    if (visible() && layout && event.target.dataset.contentFilter) {
      layout.filterTypes = [...canvas.querySelectorAll("[data-content-filter]:checked")].map(node => node.dataset.contentFilter);
      for (const group of layout.groups) group.scrollTop = 0;
      changed(); renderCanvas(); canvas.querySelector(".content-type-filter").open = true; return;
    }
    if (!visible() || !layout || !event.target.dataset.contentChoice) return;
    const key = event.target.dataset.contentChoice; layout[key] = event.target.value;
    if (key === "grouping") Object.assign(layout.groups.find(value => value.id === "main"), {path: "", grouping: layout.grouping, scrollTop: 0});
    changed(); renderCanvas();
  });
  canvas.addEventListener("input", event => {if (visible() && layout && event.target.matches("[data-content-search]")) {layout.query = event.target.value; changed(); for (const group of layout.groups) group.scrollTop = 0; const focus = event.target.selectionStart; renderCanvas(); const next = canvas.querySelector("[data-content-search]"); next.focus(); next.setSelectionRange(focus, focus);}});
  right.addEventListener("click", event => {if (!visible()) return; const channel=event.target.closest("[data-content-channel]");if(channel){chatRole=channel.dataset.contentChannel;remember();renderChatDraft();renderRight();} const next = event.target.closest("[data-content-tab]"); if (next) {tab = next.dataset.contentTab; remember(); renderRight();} if (event.target.closest("[data-content-save-retry]")) void saveLayout(); if (event.target.closest("[data-content-more]")) void retryRead();});
  left.addEventListener("click",event=>{if(!visible())return;if(event.target.closest("[data-content-run-analysis]"))void startAnalysis();if(event.target.closest("[data-content-run-evaluation]"))void startEvaluation();if(event.target.closest("[data-content-run-preparation]"))void startPreparation();if(event.target.closest("[data-content-run-paired]"))void startPreparation(true);});
  left.addEventListener("input",event=>{if(visible()&&session.current&&event.target.matches("[data-content-preparation-text]"))try{localStorage.setItem(preparationTextKey(session.current),event.target.value);}catch{}});
  left.addEventListener("click",event=>{if(event.target.closest("[data-content-models]"))void openContentModels();});
  left.addEventListener("change", event => {
    if (!visible()) return;
    if (event.target.matches("[data-content-task]")) {localLayout(); void openTask(event.target.value || null);}
    if(event.target.matches("[data-content-evaluation-kind],[data-content-evaluation-criteria],[data-content-evaluation-scope]"))void saveSettings((session.current?.taskDraft?.settings||session.current?.detail?.task.settings)?.analysisTypes||[],{evaluationScope:left.querySelector("[data-content-evaluation-scope]").value,evaluationKind:left.querySelector("[data-content-evaluation-kind]").value,evaluationCriteria:left.querySelector("[data-content-evaluation-criteria]").value});
    if (event.target.dataset.contentAnalysis) void saveSettings([...left.querySelectorAll("[data-content-analysis]:checked")].map(node => node.dataset.contentAnalysis));
  });
  left.addEventListener("submit", event => {
    if (!visible() || !event.target.matches("[data-content-create]")) return; event.preventDefault(); const token = epoch, bound = {...binding}, title = event.target.elements.title.value, next = id("ct");
    void api.save({type: "create-task", commandId: id("content-create"), taskId: next, title}, bound).then(async () => {
      if (!isCurrent(token)) return;if(creationTitles.get(bound.projectId)===title)creationTitles.delete(bound.projectId); overview.unshift({id: next, title}); await openTask(next);
    }).catch(failure => {if (isCurrent(token)) {error = taskError(failure,"taskCreateFailure"); renderLeft();}});
  });
  left.addEventListener("input",event=>{if(visible()&&event.target.matches('[data-content-create] [name="title"]'))creationTitles.set(binding.projectId,event.target.value);const data=session.current;if(!visible()||!data?.detail||!event.target.matches("[data-content-evaluation-criteria]"))return;data.taskDraft||={};data.taskDraft.settings={...data.detail.task.settings,...data.taskDraft.settings,evaluationCriteria:event.target.value};persistTaskDraft(data);});
  async function saveSettings(analysisTypes,patch={}) {
    const data = session.current; if (!data?.detail) return;
    data.taskDraft ||= {}; data.taskDraft.settings = {...data.detail.task.settings, ...data.taskDraft.settings, analysisTypes,...patch};
    persistTaskDraft(data); await saveTaskDraft(data);
  }
  async function addSelection() {
    const data = session.current, selectedMaterialIds = [...new Set([...chosen, ...layout.selectedIds])];
    data.taskDraft ||= {}; data.taskDraft.selectedMaterialIds = selectedMaterialIds; chosen = selectedMaterialIds;
    persistTaskDraft(data); await saveTaskDraft(data); if (data === session.current && visible()) renderCanvas();
  }
  function persistTaskDraft(data) {
    // A retired view leaves its exact request for the new view to replay.
    // Its late ACK must not replace that view's newer local draft.
    if (data !== session.current) return;
    try {if (!Object.keys(data.taskDraft || {}).length && !data.pendingTaskRequest) localStorage.removeItem(taskDraftKey(data));
      else localStorage.setItem(taskDraftKey(data), JSON.stringify({patch: data.taskDraft, pendingRequest: data.pendingTaskRequest || null}));} catch {}
  }
  async function saveTaskDraft(data) {
    if (data !== session.current || !visible() || !data?.detail || data.savingTask || !Object.keys(data.taskDraft || {}).length && !data.pendingTaskRequest) return;
    data.pendingTaskRequest ||= {type: "task", commandId: id("content-task"), taskId: data.taskId, expectedRevision: data.detail.task.revision, patch: JSON.parse(JSON.stringify(data.taskDraft))};
    persistTaskDraft(data); data.savingTask = true;
    try {
      data.taskSaveInFlight = api.save(data.pendingTaskRequest, data.binding);
      const ack = await data.taskSaveInFlight, sent = data.pendingTaskRequest.patch;
      data.detail.task = {...data.detail.task, ...sent, revision: ack.revision}; data.pendingTaskRequest = null;
      for (const key of Object.keys(sent)) if (JSON.stringify(data.taskDraft[key]) === JSON.stringify(sent[key])) delete data.taskDraft[key];
      persistTaskDraft(data); if (data === session.current && visible()) {error = null; chosen = data.taskDraft.selectedMaterialIds || data.detail.task.selectedMaterialIds; renderLeft({taskSettingsOnly:Object.keys(sent).every(key=>key==="settings")});}
    } catch (failure) {if (data === session.current && visible()) {error = taskError(failure,"taskSaveFailure"); renderLeft({taskSettingsOnly:Object.keys(data.pendingTaskRequest?.patch||{}).every(key=>key==="settings")});}}
    finally {data.savingTask = false; data.taskSaveInFlight = null;if(data===session.current&&visible())renderAnalysisButton();}
    if (!data.pendingTaskRequest && Object.keys(data.taskDraft).length) void saveTaskDraft(data);
  }
  function pointer(event) {const rect = canvas.getBoundingClientRect(); return {x: (event.clientX - rect.left - layout.viewport.x) / layout.viewport.zoom, y: (event.clientY - rect.top - layout.viewport.y) / layout.viewport.zoom};}
  canvas.addEventListener("pointerdown", event => {
    if(window.CanvasUiKit?.isInteractive(event.target)){return;}
    if (!visible() || !layout || gesture || event.target.closest("button,input,select,textarea,.content-overlay-toolbar")) return;
    const group = layout.groups.find(value => value.id === event.target.closest("[data-content-group]")?.dataset.contentGroup), handle = event.target.dataset.contentResize;
    const start = pointer(event);
    const mode = event.button === 1 || panKey ? "pan" : handle ? "resize" : event.target.closest(".content-group-head") ? "move" : "select";
    gesture = {pointerId: event.pointerId, start, card: event.target.closest("[data-content-item]"), clientX: event.clientX, clientY: event.clientY, before: layout.selectedIds.slice(), group, handle, origin: mode === "pan" ? {...layout.viewport} : group ? {...group} : {...layout.viewport}, mode, moved: false};
    if (event.button !== 0 && event.button !== 1) {gesture = null; return;}
    event.preventDefault(); event.stopPropagation(); canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener("pointermove", event => {
    if (!visible() || !layout || !gesture || event.pointerId !== gesture.pointerId) return;
    const at = pointer(event), dx = at.x - gesture.start.x, dy = at.y - gesture.start.y;
    if (Math.hypot(event.clientX - gesture.clientX, event.clientY - gesture.clientY) < 4 && !gesture.moved) return; gesture.moved = true;
    if (gesture.mode === "pan") {layout.viewport.x = gesture.origin.x + event.clientX - gesture.clientX; layout.viewport.y = gesture.origin.y + event.clientY - gesture.clientY; renderCanvas();}
    else if (gesture.mode === "move") {gesture.group.x = gesture.origin.x + dx; gesture.group.y = gesture.origin.y + dy; renderCanvas();}
    else if (gesture.mode === "resize") {
      const g = gesture.group, old = gesture.origin, edge = gesture.handle;
      if (edge.includes("e")) g.width = Math.max(340, old.width + dx); if (edge.includes("s")) g.height = Math.max(180, old.height + dy);
      if (edge === "w") {g.width = Math.max(340, old.width - dx); g.x = old.x + old.width - g.width;} if (edge === "n") {g.height = Math.max(180, old.height - dy); g.y = old.y + old.height - g.height;} renderCanvas();
    } else {
      const box = {x1: gesture.clientX, y1: gesture.clientY, x2: event.clientX, y2: event.clientY};
      const cards = [...canvas.querySelectorAll("[data-content-material]")].map(node => {const rect = node.getBoundingClientRect(), clip = node.closest(".content-group-body").getBoundingClientRect(), x = Math.max(rect.left, clip.left), y = Math.max(rect.top, clip.top); return {materialId: node.dataset.contentMaterial, x, y, width: Math.max(0, Math.min(rect.right, clip.right) - x), height: Math.max(0, Math.min(rect.bottom, clip.bottom) - y)};}).filter(card => card.width && card.height);
      layout.selectedIds = view.select(gesture.before, view.intersect(box, cards), {additive: event.ctrlKey || event.metaKey}); renderRight();
      for (const node of canvas.querySelectorAll("[data-content-material]")) {node.classList.toggle("selected", layout.selectedIds.includes(node.dataset.contentMaterial)); node.querySelector("input").checked = layout.selectedIds.includes(node.dataset.contentMaterial);}
      let mark = canvas.querySelector(".content-marquee"); if (!mark) {mark = document.createElement("div"); mark.className = "content-marquee"; canvas.append(mark);} const rect = canvas.getBoundingClientRect();
      Object.assign(mark.style, {left: `${Math.min(box.x1, box.x2) - rect.left}px`, top: `${Math.min(box.y1, box.y2) - rect.top}px`, width: `${Math.abs(box.x2 - box.x1)}px`, height: `${Math.abs(box.y2 - box.y1)}px`});
    }
  });
  canvas.addEventListener("pointerup", event => {if (!gesture || event.pointerId !== gesture.pointerId) return; const previous = gesture; gesture = null; canvas.querySelector(".content-marquee")?.remove(); if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId); if (previous.moved) {changed(); event.preventDefault(); event.stopPropagation();} else if (previous.mode === "select" && previous.card) toggleItem(previous.card, event); else if (previous.mode === "select" && !event.ctrlKey && !event.metaKey) {layout.selectedIds = []; changed(); renderCanvas(); renderRight();}});
  function cancelGesture(event) {
    if (!gesture || event && event.pointerId !== gesture.pointerId) return;
    const previous = gesture; gesture = null;
    if (previous.mode === "select") layout.selectedIds = previous.before;
    else if (previous.mode === "pan") layout.viewport = previous.origin;
    else Object.assign(previous.group, previous.origin);
    canvas.querySelector(".content-marquee")?.remove();
    if (canvas.hasPointerCapture(previous.pointerId)) canvas.releasePointerCapture(previous.pointerId);
    if (visible()) {renderCanvas(); renderRight();}
  }
  canvas.addEventListener("pointercancel", cancelGesture);
  canvas.addEventListener("lostpointercapture", cancelGesture);
  document.addEventListener("keydown", event => {
    if(window.CanvasUiKit?.isInteractive(event.target))return;
    if (!visible() || event.target.matches("input,textarea,select,[contenteditable='true']")) return;
    if (window.ContentViewer?.isOpen() && event.code === "Space") return;
    if (event.code === "Space") {panKey = true; event.preventDefault(); event.stopImmediatePropagation(); return;}
    // Hidden idea/code selections must never receive this tool's shortcuts.
    if (event.key === "Delete" || event.key === "Backspace" || (event.ctrlKey || event.metaKey) && ["z", "y"].includes(event.key.toLowerCase())) {event.preventDefault(); event.stopImmediatePropagation();}
  }, true);
  document.addEventListener("keyup", event => {if (event.code === "Space") panKey = false;}, true);
  window.addEventListener("blur", () => {panKey = false; cancelGesture();});
  canvas.addEventListener("wheel", event => {
    if(window.CanvasUiKit?.isInteractive(event.target)){if(event.ctrlKey)event.preventDefault();return;}if (!visible() || !layout || !event.ctrlKey) return; event.preventDefault(); event.stopPropagation(); const rect = canvas.getBoundingClientRect(), anchor = {x: event.clientX - rect.left, y: event.clientY - rect.top}; layout.viewport = window.ImplementationViewport.zoomImplementation(layout.viewport, event.deltaY < 0 ? 1.12 : 1 / 1.12, anchor); changed(); renderCanvas();}, {passive: false});
  async function openSettings({projectId,taskId:requestedTask}={}){const captured={...(binding||{})},token=epoch,nativeOwner=owner,ready=settingsReady;if(ready)await ready;const valid=()=>{const current=window.desktopAPI.workspace.binding();return visible()&&epoch===token&&owner===nativeOwner&&current?.projectId===projectId&&current.contextEpoch===captured.contextEpoch&&binding?.projectId===projectId&&taskId===requestedTask&&session.current?.taskId===requestedTask&&session.current?.detail?.task?.id===requestedTask&&session.current.binding.projectId===projectId&&session.current.binding.contextEpoch===captured.contextEpoch;};if(captured.projectId!==projectId||!valid())throw Error('Условия относятся к другой задаче Контента или проекту.');const control=left.querySelector('[data-content-evaluation-criteria]');if(!control||control.disabled)throw Error('Родные поля выбранной задачи не готовы.');control.focus({preventScroll:true});control.scrollIntoView({block:'nearest'});return {opened:true,projectId,taskId:requestedTask,scope:'future-task-settings',taskRevision:session.current.detail.task.revision};}
  window.ProjectContentMode = {openSettings, openShell, close, capture, get active() {return active;}, get zoomPercent() {return Math.round((layout?.viewport?.zoom||1)*100);}, zoomBy(direction) {if (!visible() || !layout) return; layout.viewport = window.ImplementationViewport.zoomImplementation(layout.viewport, direction > 0 ? 1.12 : 1 / 1.12, {x: canvas.clientWidth / 2, y: canvas.clientHeight / 2}); changed(); renderCanvas();}, resetZoom() {if (visible() && layout) {layout.viewport = window.ImplementationViewport.fitVisibleImplementation(layout.groups.map(group => ({position: {x: group.x, y: group.y}})), {screen: {width: canvas.clientWidth, height: canvas.clientHeight}, card: {width: Math.max(...layout.groups.map(group => group.width)), height: Math.max(...layout.groups.map(group => group.height))}, safeInset: {top: 58, right: 0, bottom: 0, left: 0}}) || {x: 0, y: 0, zoom: 1}; changed(); renderCanvas();}}};
  window.CanvasContextMenus?.register({id:'project-content',label:'Наполнение',roots:()=>[canvas,right],active:visible,context:()=>[epoch,taskId],
    resolve:event=>{const card=event.target.closest?.('[data-content-material]'),group=event.target.closest?.('[data-content-group]');return {materialId:card?.dataset.contentMaterial,groupId:group?.dataset.contentGroup};},
    items:ctx=>{const {command,section,paged}=window.CanvasContextMenuProviders,items=[];
      if(ctx.materialId)items.push(command('CO-01:'+ctx.materialId,'Открыть материал','document',()=>openMaterial(ctx.materialId)));
      const cards=[...canvas.querySelectorAll('[data-content-material]')],unique=[...new Map(cards.map(card=>[card.dataset.contentMaterial,card])).values()];
      if(unique.length)items.push(section('co:materials','Материалы','catalog',()=>paged(unique,card=>{const id=card.dataset.contentMaterial;return command('CO-01:'+id,card.querySelector('strong,h3,h4')?.textContent?.trim()||id,'document',()=>openMaterial(id));})));
      const group=layout?.groups.find(g=>g.id===ctx.groupId);
      if(group){const root=canvas.querySelector(`[data-content-group="${CSS.escape(group.id)}"]`),paths=[...new Set([...root.querySelectorAll('[data-content-path],[data-content-folder]')].map(n=>n.dataset.contentPath??n.dataset.contentFolder))];
        if(paths.length)items.push(section('co:paths','Перейти в папку','catalog',paths.map(path=>command('CO-02:'+path,path||'Корень набора','catalog',()=>{const fresh=layout.groups.find(g=>g.id===ctx.groupId);if(fresh){fresh.path=path;fresh.scrollTop=0;changed();renderCanvas();}}))));
      }
      if(layout)items.push(command('CO-03','Показывать поручения','outline',()=>{layout.showInstructions=!layout.showInstructions;changed();renderCanvas();},{checked:layout.showInstructions}));
      return items;
    }});
})();
