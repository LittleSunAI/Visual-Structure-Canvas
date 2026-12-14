"use strict";
(() => {
  const host = window.WorkspaceModeHost, originalApi = window.desktopAPI?.uiDesign;
  if (!host || !originalApi) return;
  const api=host.readOnlyApi("ui-design",originalApi,["overview","detail","executionContext"]);
  const roots = host.roots, roles = {advisor: "Ассистент", analyst: "Аналитик", layout: "Компоновщик", designer: "Дизайнер", reviewer: "Проверяющий"};
  const criteria = {layout: "Компоновка", appearance: "Оформление", icons: "Значки", effects: "Эффекты", text: "Текст", states: "Состояния", adaptation: "Адаптация", variations: "Вариации"};
  const reviewCriteria = {style: "Общий стиль", colors: "Цвета", layout: "Расположение", dimensions: "Размеры и отступы", text: "Подписи и числа", icons: "Значки", effects: "Поверхности и эффекты", behavior: "Поведение и состояния", adaptation: "Адаптация"};
  const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c]));
  function designArguments(i18n,args,argumentKeys){
    return {...args,...Object.fromEntries(Object.entries(argumentKeys).map(([name,key])=>[name,i18n.t(key)]))};
  }
  function designText(key,native,args={},argumentKeys=null){
    const i18n=window.CanvasI18n;
    const label=i18n?.getState().applied?i18n.t(key,argumentKeys?designArguments(i18n,args,argumentKeys):args):native.replace(/\{([A-Za-z]+)\}/gu,(token,name)=>Object.hasOwn(args,name)?String(args[name]):token);
    return `<span data-design-l10n="${esc(key)}" data-design-args="${esc(JSON.stringify(args))}"${argumentKeys?` data-design-argument-keys="${esc(JSON.stringify(argumentKeys))}"`:""}>${esc(label)}</span>`;
  }
  function setDesignMessage(node,key,native,args={},argumentKeys=null){
    node.innerHTML=designText(key,native,args,argumentKeys);
    const i18n=window.CanvasI18n;
    if(i18n?.getState().applied)i18n.bind(node.firstElementChild,key,{
      args:argumentKeys?()=>designArguments(i18n,args,argumentKeys):args
    });
  }
  function appendUnavailableMaterial(container){
    const message=document.createElement("p");
    message.className="ui-design-error";
    container.append(message);
    setDesignMessage(message,"design.canvas.unavailable","Материал недоступен");
  }
  function designReadDiagnostic(value){
    const diagnostic=String(value?.message||value);
    const detail=diagnostic.replace(/^Error invoking remote method 'ui-design:(?:material|open-working-preview)': (?:\w*Error: )?/u,'');
    return {diagnostic,detail};
  }
  for(const [id,native]of Object.entries(roles))Object.defineProperty(roles,id,{enumerable:true,get:()=>window.CanvasI18n?.getState().applied?window.CanvasI18n.t('design.role.'+id):native});
  const glyph = name => `<img class="ui-design-glyph" src="assets/ui-design/${name}.png" alt="">`;
  const icon = (action, title, asset) => `<button class="ui-design-icon" data-ud-action="${action}" title="${esc(title)}" aria-label="${esc(title)}">${asset === "document" ? glyph("eye") : asset === "history" ? glyph("library") : asset === "search" ? glyph("eye") : `<img src="assets/advisor-ui/${asset}.png" alt="">`}</button>`;
  const options = (values, current) => Object.entries(values).map(([key, title]) => `<option value="${esc(key)}"${key === current ? " selected" : ""}>${esc(title)}</option>`).join("");
  const modal = document.createElement("dialog"); modal.className = "ui-design-modal"; document.body.append(modal);
  function cleanupModal() {if(!modalView && !nativeView)return;capturePanel(modal);stopWorkingFrame();invalidateContext();modal.replaceChildren();panelContexts.delete(modal);modalView=null;if(active && host.activeOwner===owner)renderCanvas();else stampControls();}
  function closeModal(nativeClosed=false) {
    const context=nativeView?.context || (modalView && captureContext(modalView)), opener=modalView?.opener;
    const canFocus=context && isContextCurrent(context);
    if(nativeClosed)stopWorkingFrame(true);
    modal.close();cleanupModal();
    if(canFocus && active && samePanelContext(context,panelContext())){
      const controls=[...roots.canvas.querySelectorAll('summary,button,input,select,textarea')];
      const target=opener && availablePanelControl(opener,roots.canvas) ? opener : controls.find(node=>availablePanelControl(node,roots.canvas));
      target?.focus({preventScroll:true});
    }
  }
  modal.addEventListener("cancel",event=>{event.preventDefault();closeModal();});
  modal.addEventListener("close", () => {if(!modal.open)cleanupModal();});
  let owner = null, active = false, epoch = 0, overview = null, detail = null, taskId = null, role = "advisor", mode = "compact", screenId = null, selected = null;
  let unsubscribe = null, voice = null, draftTimer = null, refreshTimer = null, loading = 0, zoom = 1, modalView = null, error = "", newSettings = null;
  let generation = 0, contextIdentity = "", contextOwner = host.activeOwner, newTitle = "", nativeView = null;
  let activationReady=null;
  function localizeDesign(surface){
    const i18n=window.CanvasI18n;if(!active||!i18n?.getState().applied)return;const settings=state()?.settings||newSettings;if(!settings)return;
    const applies=root=>!surface||surface===root;
    const bind=(root,selector,key,options)=>{for(const node of root?.querySelectorAll(selector)||[])i18n.bind(node,key,options);};
    const bindLabel=(root,selector,key)=>{for(const attribute of ['title','aria-label'])bind(root,selector,key,{attribute});};
    const caption=(target,key)=>{const node=target&&[...target.childNodes].find(n=>n.nodeType===3&&n.nodeValue.trim());if(node)i18n.bind(target,key,{textNode:node});};
    for(const root of [roots.left,roots.canvas,roots.right,roots.chat,modal].filter(applies)){
      for(const node of root.querySelectorAll('[data-design-l10n]')){
        const args=JSON.parse(node.dataset.designArgs||'{}');
        const keys=node.dataset.designArgumentKeys&&JSON.parse(node.dataset.designArgumentKeys);
        i18n.bind(node,node.dataset.designL10n,{args:keys?()=>designArguments(i18n,args,keys):args});
      }
      for(const image of root.querySelectorAll('[data-design-material-alt]'))i18n.bind(image,'design.canvas.materialAlt',{attribute:'alt'});
      for(const row of root.querySelectorAll('.ui-design-scene-row')){
        const title=row.querySelector('.ui-design-scene-text > strong,.ui-design-scene-text > label > span').textContent;
        for(const [selector,key] of [['[data-ud-scene-select]','select'],['[data-ud-scene-open]','open']]){
          bind(row,selector,'design.scene.'+key,{attribute:'aria-label',args:{title}});
        }
      }
    }
    if(applies(roots.canvas)){
      bind(roots.canvas,'[data-ud-screen]','design.canvas.screen',{attribute:'aria-label'});
      bind(roots.canvas,'[data-ud-screen] option[value=""]','design.canvas.incoming');
      bindLabel(roots.canvas,'[data-ud-expand]','design.canvas.toggleVariants');
      for(const [direction,key] of [['-1','previousPicture'],['1','nextPicture']])bindLabel(roots.canvas,'[data-ud-browse="'+direction+'"]','design.materialCard.'+key);
      bindLabel(roots.canvas,'.ui-design-card [data-ud-action="eye"]','design.materialCard.quickView');
      bindLabel(roots.canvas,'.ui-design-card [data-ud-action="discuss"]','design.materialCard.discuss');
      bindLabel(roots.canvas,'.ui-design-card [data-ud-action="apply"]:enabled','design.materialCard.applyHere');
      bindLabel(roots.canvas,'.ui-design-card [data-ud-action="apply"]:disabled','design.materialCard.assignFirst');
      bind(roots.canvas,'.ui-design-compare-check','design.materialCard.compare',{attribute:'title'});
      for(const node of roots.canvas.querySelectorAll('[data-ud-compare-select]')){
        const title=node.closest('.ui-design-card').querySelector(':scope > small').textContent;
        i18n.bind(node,'design.materialCard.compareNamed',{attribute:'aria-label',args:{title}});
      }
    }
    if(applies(roots.chat)){
      bindLabel(roots.chat,'.ui-design-toolbar [data-ud-action="preview"]','design.canvas.preview');
      bindLabel(roots.chat,'.ui-design-toolbar [data-ud-action="library"]','design.canvas.library');
      bindLabel(roots.chat,'form [data-ud-action="import"]','design.materialCard.attach');
      for(const node of roots.chat.querySelectorAll('[data-ud-role]'))i18n.bind(node,'design.role.'+node.dataset.udRole);
      bind(roots.chat,'[name="message"]','design.canvas.composer',{attribute:'placeholder'});
      bind(roots.chat,'[name="message"]','design.canvas.chatRole',{attribute:'aria-label',args:()=>({role:i18n.t('design.role.'+role)})});
      bind(roots.chat,'label:has([name="amend"])','design.canvas.amendTitle',{attribute:'title'});
      bind(roots.chat,'[data-ud-action="implement"]','design.canvas.implementTitle',{attribute:'title'});
      bind(roots.chat,'[type="submit"]','action.send');
      bind(roots.chat,'[data-ud-task] option[value=""]','nav.newTask');
      bind(roots.chat,'[data-ud-task]','design.canvas.taskSelector',{attribute:'aria-label'});
      bindLabel(roots.chat,'[data-ud-action="new"]','design.canvas.createTask');
      bindLabel(roots.chat,'[data-ud-voice]:not([aria-pressed])','design.canvas.recordVoice');
    }
    if(applies(roots.right)){
      bind(roots.right,'[data-ud-answer]','design.canvas.answerField',{attribute:'aria-label'});
      bind(roots.right,'[data-ud-assign-part] option[value=""]','design.canvas.wholeShort');
      bind(roots.right,'[data-ud-assign-screen]','design.canvas.screen',{attribute:'aria-label'});
      bind(roots.right,'[data-ud-assign-part]','design.canvas.part',{attribute:'aria-label'});
      bind(roots.right,'[data-ud-comment]','design.canvas.comment',{attribute:'aria-label'});
    }
    if(applies(roots.left)){
    for(const [section,key]of [['task','task'],['what','what'],['preferences','preferencesSection'],['materials','materialsSection'],['models','models'],['review','reviewSection']])bind(roots.left,'[data-locale-design-section="'+section+'"] > summary','design.'+key);
    bind(roots.left,'[data-ud-task]','design.savedTask',{attribute:'aria-label'});bind(roots.left,'[data-ud-task] option[value=""]','nav.newTask');bind(roots.left,'[data-ud-title]','design.taskTitle',{attribute:'placeholder'});bind(roots.left,'[data-ud-title]','design.taskTitle',{attribute:'aria-label'});caption(roots.left.querySelector('[data-ud-origin]')?.closest('label'),'design.startFrom');
    for(const option of roots.left.querySelectorAll('[data-ud-origin] option'))i18n.bind(option,'design.origin.'+option.value);
    for(const [action,key]of [['create','design.create'],['new','nav.newTask'],['export-task','design.export'],['import-task','action.import'],['preferences','design.preferences'],['import','design.addMaterials'],['models','design.modelsAction'],['review-settings','design.reviewAction']])bind(roots.left,'[data-ud-action="'+action+'"]',key);
    for(const input of roots.left.querySelectorAll('input[name="criteria"]'))caption(input.closest('label'),'design.criterion.'+input.value);
    bind(roots.left,'[data-locale-design-section="what"] > small,[data-locale-design-section="what"] > .sidebar-section-body > small',taskId?'design.wishesHelp':'design.creationHelp');for(const mode of ['user','advisor']){bind(roots.left,'[data-ud-owner="'+mode+'"]','design.owner.'+mode);bind(roots.left,'[data-ud-owner="'+mode+'"]','design.ownerHelp.'+mode,{attribute:'title'});}
    caption(roots.left.querySelector('[data-ud-generation]')?.closest('label'),'design.generation');bind(roots.left,'[data-locale-design-section="materials"] > small,[data-locale-design-section="materials"] > .sidebar-section-body > small','design.materialsHelp');
    }
    if(!applies(modal)||!modalView)return;const kind=modalView.kind;
    bind(modal,'[data-ud-action="modal-close"]','action.close',{attribute:'aria-label'});
    bind(modal,'footer [data-ud-action="modal-close"]','action.close');
    bindLabel(modal,'[data-ud-action="maximize"]','design.preview.maximize');
    bind(modal,'[data-ud-preview-screen]','design.preview.displayScreen',{attribute:'aria-label'});
    bind(modal,'[data-ud-preview-screen] option[value=""][data-ud-unavailable]','design.canvas.screenUnavailable');
    bind(modal,'[data-ud-preview-screen] option[value=""]:not([data-ud-unavailable])','design.preview.noScreen');
    bind(modal,'[data-ud-preview-theme]','design.preview.assemblyTheme',{attribute:'aria-label'});
    for(const node of modal.querySelectorAll('[data-ud-preview-browse]')){
      const titleNode=node.parentElement.querySelector(':scope > span');
      const titleKey=titleNode.firstElementChild?.dataset.designL10n;
      const args=titleKey?()=>({title:i18n.t(titleKey)}):{title:titleNode.textContent};
      i18n.bind(node,node.dataset.udPreviewBrowse==='-1'?'design.preview.previousNamed':'design.preview.nextNamed',{attribute:'aria-label',args});
    }
    for(const [direction,key] of [['-1','previousPicture'],['1','nextPicture']])bindLabel(modal,'[data-ud-eye-browse="'+direction+'"]','design.materialCard.'+key);
    bind(modal,'[data-ud-action="discuss"][data-ud-id]','design.materialCard.currentChat');
    bind(modal,'[data-ud-demo-title]','design.preview.demoTitle',{attribute:'placeholder'});
    bind(modal,'[data-ud-working-preview] option[value=""]','design.preview.imageAssembly');
    bind(modal,'[data-ud-working-preview] option[data-ud-invalid-sample="generic"]','design.sample.unavailable');
    bind(modal,'[data-ud-working-preview] option[data-ud-invalid-sample="theme"]','design.sample.unavailableTheme');
    bind(modal,'[data-ud-action="base"]','design.preview.openBase');
    bind(modal,'[data-ud-action="inspection-retry"]','design.preview.retry');
    bind(modal,'[data-ud-assembly-comment]','design.preview.assemblyComment',{attribute:'aria-label'});
    bind(modal,'[data-ud-assembly-comment]','design.preview.assemblyCommentPlaceholder',{attribute:'placeholder'});
    bind(modal,'[data-ud-preview-theme] option[value="base"]','design.preview.baseTheme');
    bind(modal,'[data-ud-compare-divider]','design.preview.divider',{attribute:'aria-label'});
    if(!['models','preferences','review-settings'].includes(kind))return;
    bind(modal,'header > strong',kind==='models'?'design.models':kind==='preferences'?'design.preferences':'design.review.title');bind(modal,'[data-ud-action="modal-close"]','action.close',{attribute:'aria-label'});
    if(kind==='models')for(const select of modal.querySelectorAll('[data-ud-model]')){const role=select.dataset.udModel;if(!Object.hasOwn(roles,role))continue;const row=select.closest('.ui-design-model-row'),roleArgs=()=>({role:i18n.t('design.role.'+role)});bind(row,':scope > span','design.role.'+role);i18n.bind(select,'design.modelForRole',{attribute:'aria-label',args:roleArgs});const automatic=select.querySelector('option[value=""]');if(automatic)i18n.bind(automatic,'models.application');const effort=row.querySelector('[data-ud-effort]');i18n.bind(effort,'design.effortForRole',{attribute:'aria-label',args:roleArgs});for(const option of effort?.options||[]){if(!option.value)i18n.bind(option,'models.auto');else if(['low','medium','high','xhigh','max','ultra'].includes(option.value))i18n.bind(option,'models.rawEffort.'+option.value);}}
    if(kind==='preferences'){
      for(const button of modal.querySelectorAll('[data-ud-setting]'))i18n.bind(button,'design.preference.'+button.dataset.udSetting+'.'+button.dataset.udValue);
      for(const group of modal.querySelectorAll('[data-ud-section]')){const key=group.dataset.udSection,summary=group.querySelector(':scope > summary'),node=summary&&[...summary.childNodes].find(n=>n.nodeType===3&&n.nodeValue.trim());if(node)i18n.bind(summary,'design.preferenceSummary',{textNode:node,args:()=>({label:i18n.t('design.preference.'+key+'.label')})});const current=settings.preferences[key],small=group.querySelector(':scope > summary > small');if(small&&key!=='variation')i18n.bind(small,'design.selectedPreference',{args:()=>({value:i18n.t('design.preference.'+key+'.'+current)})});}
      for(const select of modal.querySelectorAll('[data-ud-variation]')){caption(select.closest('label'),'design.variation.'+select.dataset.udVariation);for(const option of select.options)i18n.bind(option,'design.variationChoice.'+option.value);}
      const small=modal.querySelectorAll(':scope > section > small');if(small.length>=2){i18n.bind(small[0],'design.effectsHint');i18n.bind(small[small.length-1],'design.iconsHint');}if(taskId)bind(modal,':scope > section > p','design.preferencesSaved');
    }
    if(kind==='review-settings'){
      bind(modal,'legend','design.review.legend');for(const input of modal.querySelectorAll('input[name="review-criteria"]'))i18n.bind(input.closest('label').querySelector('span'),'design.review.'+input.value);
      for(const [selector,key]of [['[data-ud-review-strictness]','strictness'],['[data-ud-review-comment]','comment']])bind(modal,selector+'','design.review.'+key,{attribute:'aria-label'});
      for(const [selector,key]of [['[data-ud-review-strictness]','strictness'],['[data-ud-review-comment]','comment']]){const control=modal.querySelector(selector);if(control)i18n.bind(control.closest('label').querySelector('span'),'design.review.'+key);}
      for(const [value,key]of [['style','styleMatch'],['close','closeMatch'],['exact','exactMatch']])bind(modal,'[data-ud-review-strictness] option[value="'+value+'"]','design.review.'+key);bind(modal,'.ui-design-review-hint','design.review.hint');bind(modal,'[data-ud-action="save-review"]','action.save');
    }
  }
  window.CanvasI18n?.subscribe(()=>localizeDesign());
  let execution=null,executionRead=null,executionReadAgain=false,executionSequence=0,pendingExecution=null;
  const executionScope=()=>({owner,epoch,binding:binding()});
  const executionCurrent=at=>active&&at.owner===owner&&at.epoch===epoch&&host.activeOwner===owner&&JSON.stringify(at.binding)===JSON.stringify(binding());
  function executionView(){
    if(execution?.status!=='available')return null;const action=execution.control?.action,continuing=['continue','resume'].includes(action),held=execution.hold&&!execution.busy;
    return {...execution,ownerId:execution.taskId,title:'UI-дизайн · '+execution.title+(execution.assistantWait?' · ожидает вашей проверки':execution.hold?' · пауза запрошена':''),activeAction:held&&!continuing?(action==='interrupt'?'interrupt':'pause'):null,pendingAction:continuing&&execution.hold?'continue':execution.hold&&execution.busy?(action==='interrupt'?'interrupt':'pause'):null};
  }
  function refreshExecution(){
    if(!active||!api.executionContext)return Promise.resolve(null);if(executionRead){executionReadAgain=true;return executionRead;}
    const at=executionScope(),serial=++executionSequence;const work=(async()=>{do{executionReadAgain=false;let value=null;try{value=await api.executionContext(at.binding);}catch(_){}if(!executionCurrent(at)||serial!==executionSequence)return null;execution=value;const form=roots.chat.querySelector('[data-ud-composer]');if(form)window.SharedChatView?.get(form)?.setExecution(executionView());}while(executionReadAgain&&executionCurrent(at));return execution;})().finally(()=>{if(executionRead===work)executionRead=null;});executionRead=work;return work;
  }
  async function executionCommand(action,captured){
    if(!captured?.allowedActions?.includes(action)||!api.controlExecution)return;const at=executionScope(),nativeAction=action==='pause'?'pause-boundary':action;
    const request=pendingExecution?.projectId===at.binding.projectId&&pendingExecution.action===nativeAction?pendingExecution.request:{taskId:captured.taskId,commandId:'ui-control-'+crypto.randomUUID(),action:nativeAction,contextRevision:captured.context.revision,expectedRevision:captured.taskRevision};pendingExecution={projectId:at.binding.projectId,action:nativeAction,request};
    try{await api.controlExecution(request,at.binding);if(pendingExecution?.request===request)pendingExecution=null;}
    catch(value){if(/STALE_REVISION|TARGET_MISMATCH|UI_CONTROL_IDEMPOTENCY_CONFLICT/.test(String(value.code)+' '+value.message)&&pendingExecution?.request===request)pendingExecution=null;if(executionCurrent(at))showError(value);}
    finally{if(executionCurrent(at))await refreshExecution();}
  }
  let nativeClosing = Promise.resolve(null);
  let nativeClosingContext = null;
  const controlContexts = new WeakMap();
  let assignmentPanel = null, assignmentIdentity = null, assignmentPending = null, assignmentError = null;
  const imageTargets = new WeakMap();
  const questionControls = new WeakMap(), answerPending = new Map();
  let ordinaryPending = null, ordinaryResult = null;
  const sampleControls = new WeakMap(), sampleSurfaces = new WeakMap();
  let scenePending = null, confirmedDetail = 0;
  const sceneControls = new WeakMap(), sceneSurfaces = new WeakMap();
  const viewed = new Map(), expanded = new Map(), localDrafts = new Map(), comparisonSelections = new Map(), panelDrafts = new Map();
  const panelDraftKey = (kind, value, context) => `${context ? context.binding.projectId : bindingId()}/${context ? context.taskId : taskId}/${kind}/${value}`;
  const sectionKey = node => node.dataset.udSection || node.querySelector(":scope>summary")?.textContent.replace(/\s*\(\d+\)$/u, "");
  const panelSections = root => new Map([...root.querySelectorAll("details")].map(node => [sectionKey(node), node.open]));
  function restorePanelSections(root, sections) {for (const node of root.querySelectorAll("details")) {const key = sectionKey(node); if (sections.has(key)) node.open = sections.get(key);}}
  // Keep the context of the DOM, rather than attributing old controls to fresh detail.
  const panelContexts = new WeakMap();
  const surfaceSections = new Map();
  // Action state never substitutes for persisted sceneSelections.
  const sceneActions = new Map();
  const panelContext = () => captureContext({origin:"current",view:"canvas"});
  // Local screen/theme navigation keeps a panel in the same task and owner.
  const samePanelContext = (a, b) => a && b && JSON.stringify(a.binding)===JSON.stringify(b.binding) && a.taskId===b.taskId && a.owner===b.owner && a.epoch===b.epoch;
  function panelControlIdentity(node) {
    const sections=[];
    for(let parent=node.parentNode;parent;parent=parent.parentNode)if(parent.tagName?.toLowerCase()==="details"){
      const key=sectionKey(parent);sections.unshift(key);
      // A job keeps its control identity when it moves between current/history.
      if(key?.startsWith("p6-job:"))break;
    }
    const scene=node.closest?.("[data-ud-scene]");
    return JSON.stringify([node.tagName,sections,scene ? [scene.dataset.udSceneSource,scene.dataset.udSceneArea,scene.dataset.udSceneOrigin,scene.dataset.udSceneSavedId] : null,{...node.dataset},node.name || "",["checkbox","radio"].includes(node.type || node.attributes?.type) ? node.value : ""]);
  }
  function availablePanelControl(node, root) {
    if(!node.isConnected || node.disabled)return false;
    for(let child=node,parent=node;parent && parent!==root;child=parent,parent=parent.parentNode){
      if(parent.hidden || parent.hasAttribute?.("hidden"))return false;
      if(parent.tagName?.toLowerCase()==="details" && !parent.open && child!==parent.querySelector(":scope>summary"))return false;
    }
    return true;
  }
  function captureLocalPanel(root) {
    const context=panelContext(), previous=panelContexts.get(root);
    if(!active || host.activeOwner!==owner || !samePanelContext(previous,context))return {context};
    // Text drafts are local values, including an explicitly empty string.
    const textControls=[];
    for(const node of root.querySelectorAll("[data-ud-answer],[data-ud-comment-material]")){
      const kind=node.hasAttribute("data-ud-answer") ? "answer" : "comment", id=node.dataset.udAnswer ?? node.dataset.udCommentMaterial;
      panelDrafts.set(panelDraftKey(kind,id,previous),node.value);
      textControls.push({identity:panelControlIdentity(node),question:questionControls.get(node)?.identity,start:node.selectionStart,end:node.selectionEnd,direction:node.selectionDirection,top:node.scrollTop,left:node.scrollLeft});
    }
    const title=root.querySelector("[data-ud-title]");if(title && !taskId)newTitle=title.value;
    const node=root.contains(document.activeElement) ? document.activeElement : null;
    return {context,sections:panelSections(root),top:root.scrollTop,left:root.scrollLeft,textControls,
      focused:node && {identity:panelControlIdentity(node),question:questionControls.get(node)?.identity,start:node.selectionStart,end:node.selectionEnd,direction:node.selectionDirection,top:node.scrollTop,left:node.scrollLeft}};
  }
  function restoreLocalPanel(root, snapshot) {
    const context=panelContext();panelContexts.set(root,context);
    if(!active || host.activeOwner!==owner || !samePanelContext(snapshot.context,context) || !snapshot.sections){root.scrollTop=0;root.scrollLeft=0;return;}
    restorePanelSections(root,snapshot.sections);
    for(const saved of snapshot.textControls || []){
      const node=[...root.querySelectorAll("[data-ud-answer],[data-ud-comment-material]")].find(node=>panelControlIdentity(node)===saved.identity);
      if(!node || (saved.question && !sameQuestion(saved.question,questionControls.get(node)?.identity)))continue;
      if(saved.start!=null && typeof node.setSelectionRange==="function")try{node.setSelectionRange(saved.start,saved.end,saved.direction);}catch{}
      node.scrollTop=saved.top;node.scrollLeft=saved.left;
    }
    const saved=snapshot.focused, node=saved && [...root.querySelectorAll("summary,button,input,select,textarea")].find(node=>panelControlIdentity(node)===saved.identity);
    if(node && availablePanelControl(node,root) && (!saved.question || sameQuestion(saved.question, questionControls.get(node)?.identity))){
      node.focus({preventScroll:true});
      if(saved.start!=null && typeof node.setSelectionRange==="function")try{node.setSelectionRange(saved.start,saved.end,saved.direction);}catch{}
      node.scrollTop=saved.top;node.scrollLeft=saved.left;
    }
    root.scrollTop=snapshot.top;root.scrollLeft=snapshot.left;
  }
  const comparison = () => {
    const key = `${bindingId()}/${taskId}`;
    if (!comparisonSelections.has(key)) comparisonSelections.set(key, new Set());
    return comparisonSelections.get(key);
  };
  const comparisonItems = (context = readContext({origin:"current",view:"canvas"})) => contextMaterials(context).filter(item => comparison().has(item.id) && comparableMaterial(item));
  const state = () => detail?.state;
  const bindingId = () => window.desktopAPI?.workspace?.binding?.()?.projectId;
  const binding = () => ({...(window.desktopAPI?.workspace?.binding?.() || {})});
  function invalidateContext() {generation++;contextIdentity="";ordinaryPending=null;ordinaryResult=null;scenePending=null;sceneActions.clear();assignmentPending=null;assignmentIdentity=null;assignmentPanel=null;assignmentError=null;}
  function readContext(origin = modal.open && modalView ? modalView : {origin:"current", view:"canvas"}) {
    const data = state()?.taskId === taskId ? state() : null, savedId = origin.savedId ?? null;
    const isSaved = origin.origin === "saved" || savedId !== null;
    const saved = isSaved ? data?.demonstrations?.find(item=>item.id===savedId) : null;
    const assembly = isSaved ? saved?.assembly : data?.currentAssembly;
    return {binding:binding(), taskId, owner, epoch, generation, view:origin.kind || origin.view || "canvas", dialog:origin===modalView ? modalView : null,
      origin:isSaved ? "saved" : "current", readonly:isSaved || Boolean(origin.readonly), inspection:Boolean(origin.inspection), savedId, saved,
      screenId:Object.hasOwn(origin,"screenId") ? origin.screenId : screenId, theme:assembly?.theme, available:!isSaved || Boolean(saved && assembly),
      screens:(isSaved ? saved?.screens : data?.screens) || [], assembly, themes:(isSaved ? saved?.themes : data?.themes) || [],
      materials:data?.materials || [], materialAssignments:(isSaved ? saved?.materialAssignments : data?.materials) || [],
      workingPreviews:(isSaved ? saved?.workingPreviews : data?.workingPreviews) || []};
  }
  function resolveDescriptor(context, source, id) {
    const unavailable = {available:false,source,id};
    if (!context.available) return unavailable;
    if (source === "scene") {
      // Pick the source before resolving it: a missing saved material join must
      // not silently fall through to an HTML scene with the same id.
      if(context.materials.some(item=>item.id===id && item.kind==="scene"))return resolveDescriptor(context,"material",id);
      if(context.origin==="saved" && context.materialAssignments.some(item=>item.id===id) && !context.materials.some(item=>item.id===id))return resolveDescriptor(context,"material",id);
      if(context.workingPreviews.some(item=>item.id===id && item.kind==="scene"))return resolveDescriptor(context,"working-preview",id);
      return unavailable;
    }
    if (source === "working-preview") {const item=context.workingPreviews.find(item=>item.id===id);return item ? {...item,available:true,source} : unavailable;}
    const original = context.materials.find(item=>item.id===id);
    if (!original) return unavailable;
    if (context.origin === "saved") {
      const assignment=context.materialAssignments.find(item=>item.id===id);
      return assignment ? {...original,screenId:assignment.screenId,partId:assignment.partId,available:true,source} : unavailable;
    }
    return {...original,available:true,source};
  }
  function contextMaterials(context) {return context.materialAssignments.map(item=>resolveDescriptor(context,"material",item.id)).filter(item=>item.available);}
  function hasRealArea(context, id, partId) {const area=context.screens.find(item=>item.id===id);return Boolean(area && (!partId || partId==="whole" || area.parts?.some(item=>item.id===partId)));}
  function sceneThemeCompatible(context, item) {
    if(!item.themeId)return true;
    const seen=new Set();let themeId=context.assembly?.theme;
    while(themeId && !seen.has(themeId)){
      if(themeId===item.themeId)return true;
      seen.add(themeId);themeId=context.themes.find(theme=>theme.id===themeId)?.baseThemeId;
    }
    return false;
  }
  function sceneThemeLabel(context, item, compatible) {
    const themeName=item.themeId==="base" ? "Основная" : context.themes.find(theme=>theme.id===item.themeId)?.title || item.themeId;
    if(!item.themeId)return {themeKind:"shared",themeLabel:"Общая"};
    if(item.themeId===context.assembly?.theme)return {themeKind:"current",themeLabel:`Текущая тема: ${themeName}`};
    return compatible ? {themeKind:"ancestor",themeLabel:`Из темы: ${themeName}`} : {themeKind:"incompatible",themeLabel:"Сцена недоступна в текущей теме"};
  }
  // Synchronous read models only. Descriptors remain raw until DOM rendering;
  // no file reads, selection repair or current-to-saved fallback happen here.
  function readScenes(context) {
    const scenes={items:[],incoming:[],unavailable:[],invalidSelections:[]},seen=new Set();
    // An assignment proves the saved material source, but cannot reconstruct
    // its missing kind/file or authorize substitution by a preview descriptor.
    if(context.origin==="saved")for(const assignment of context.materialAssignments){
      if(!seen.has(assignment.id) && !context.materials.some(item=>item.id===assignment.id)){
        seen.add(assignment.id);scenes.unavailable.push({...resolveDescriptor(context,"material",assignment.id),reason:"missing",message:"Материал недоступен"});
      }
    }
    for(const source of ["material","working-preview"]){
      const candidates=source==="material" ? context.materials : context.workingPreviews;
      for(const candidate of candidates){
        if(candidate.kind!=="scene" || seen.has(candidate.id))continue;
        seen.add(candidate.id);
        const descriptor=resolveDescriptor(context,source,candidate.id);
        if(!descriptor.available){scenes.unavailable.push({...descriptor,reason:"missing",message:"Материал недоступен"});continue;}
        const real=hasRealArea(context,descriptor.screenId,descriptor.partId),compatible=sceneThemeCompatible(context,descriptor);
        const item={...descriptor,areaKey:real ? `${descriptor.screenId}/${descriptor.partId || "whole"}` : null,
          compatible,readable:true,checked:false,selectable:real && compatible && !context.readonly,
          ...sceneThemeLabel(context,descriptor,compatible),message:real ? null : "Назначьте сцену экрану/части"};
        scenes.items.push(item);if(!real)scenes.incoming.push(item);
      }
    }
    const selections=context.assembly?.sceneSelections;
    if(selections!==undefined && (!selections || typeof selections!=="object" || Array.isArray(selections))){
      scenes.invalidSelections.push({key:null,invalidSelectedIds:[],malformed:true,warning:"Есть недоступные выбранные сцены"});
    }else for(const key of Object.keys(selections || {})){
      // Keep diagnostics under the original key, including deleted areas.
      const separator=key.indexOf("/"),id=key.slice(0,separator),partId=key.slice(separator+1);
      const area=readSceneArea(context,id,partId,scenes,key);
      if(area.warning)scenes.invalidSelections.push(area);
    }
    return scenes;
  }
  function readSceneArea(context, id, partId="whole", scenes=readScenes(context), key=`${id}/${partId || "whole"}`) {
    const real=hasRealArea(context,id,partId),local=real ? scenes.items.filter(item=>item.areaKey===key) : [];
    const available=local.filter(item=>item.compatible),otherThemes=local.filter(item=>!item.compatible);
    const selections=context.assembly?.sceneSelections;
    const damaged=selections!==undefined && (!selections || typeof selections!=="object" || Array.isArray(selections));
    const raw=damaged ? undefined : selections?.[key],malformed=damaged || (Boolean(raw) && !Array.isArray(raw));
    const selectedIds=[...new Set(Array.isArray(raw) ? raw : malformed && raw!==undefined ? [raw] : [])];
    const checkedIds=new Set(Array.isArray(raw) ? selectedIds.filter(selectedId=>available.some(item=>item.id===selectedId)) : []);
    const invalidSelectedIds=selectedIds.filter(selectedId=>!checkedIds.has(selectedId));
    const invalidSelections=invalidSelectedIds.map(selectedId=>{
      const scene=resolveDescriptor(context,"scene",selectedId),material=resolveDescriptor(context,"material",selectedId);
      const descriptor=scene.source!=="scene" ? scene : material.available ? material : resolveDescriptor(context,"working-preview",selectedId);
      const item=scenes.items.find(item=>item.id===selectedId);
      const reason=malformed ? "malformed" : !descriptor.available ? "missing" : descriptor.kind!=="scene" ? "kind" : !item?.areaKey || item.areaKey!==key || !real ? "area" : "theme";
      return {id:selectedId,reason,message:reason==="missing" ? "Материал недоступен" : "Есть недоступные выбранные сцены"};
    });
    return {key,real,available:available.map(item=>({...item,checked:checkedIds.has(item.id)})),otherThemes,
      checkedIds,invalidSelectedIds,invalidSelections,malformed,
      warning:malformed || invalidSelectedIds.length ? "Есть недоступные выбранные сцены" : null};
  }
  const htmlMaterial = item => [".html", ".htm"].includes(String(item.extension || "").toLowerCase());
  const readableMaterial = item => item.available && item.source==="material" && !htmlMaterial(item);
  const ordinaryMaterial = item => readableMaterial(item) && item.kind!=="scene";
  const comparableMaterial = item => ordinaryMaterial(item) && [".png", ".jpg", ".jpeg", ".webp"].includes(item.extension);
  const materialArea = (item, id, partId) => item.screenId===id && (item.partId || "whole")===(partId || "whole");
  const baseMaterial = (context, item, id, partId) => ordinaryMaterial(item) && materialArea(item,id,partId) && hasRealArea(context,id,partId) && (!item.themeId || item.themeId===context.theme);
  const applicableMaterial = (context, item) => ordinaryMaterial(item) && hasRealArea(context,item.screenId,item.partId);
  const ordinarySample = (context, item, id) => item.available && item.source==="working-preview" && item.kind!=="scene" && hasRealArea(context,id) && (!item.screenId || item.screenId===id) && item.themeId===context.theme;
  function selectedBase(context, id, partId) {
    const item=resolveDescriptor(context,"material",context.assembly?.selections?.[`${id}/${partId || "whole"}`]);
    return baseMaterial(context,item,id,partId) ? item : null;
  }
  function effectiveOrdinary(context, id) {
    if(!id)return {id:null,source:null,descriptor:null,reason:null};
    const own=context.assembly?.previewSelections?.[id], selectedId=own || context.assembly?.previewSelections?.whole;
    if(!selectedId)return {id:null,source:null,descriptor:null,reason:null};
    const item=resolveDescriptor(context,"working-preview",selectedId);
    const reason=!item.available ? "missing" : item.kind==="scene" ? "scene" : !hasRealArea(context,id) || (item.screenId && item.screenId!==id) ? "area" : item.themeId!==context.theme ? "theme" : null;
    return {id:selectedId,source:own ? "own" : "whole",descriptor:reason ? null : item,reason};
  }
  function areaState(context, id, partId) {
    const rawId=context.assembly?.selections?.[`${id}/${partId || "whole"}`], selected=resolveDescriptor(context,"material",rawId);
    const base=selectedBase(context,id,partId), real=hasRealArea(context,id,partId);
    const items=real ? contextMaterials(context).filter(item=>baseMaterial(context,item,id,partId)) : [];
    const samples=(!partId || partId==="whole") ? ordinaryItems(context,id) : [];
    // Count real assigned scenes, including other themes, with materials taking precedence.
    const scenes=readSceneArea(context,id,partId);
    const sampleCount=new Set(samples.map(item=>item.id)).size, rasterCount=items.filter(comparableMaterial).length;
    const sceneCount=scenes.available.length+scenes.otherThemes.length;
    const presence = !rasterCount && sampleCount ? designText("design.canvas.baseSamples","Картинок основы нет · работающие образцы: {count}",{count:sampleCount}) : !items.length && !sampleCount ? sceneCount ? designText("design.canvas.noBaseMaterials","Материалов основы пока нет") : designText("design.canvas.noMaterials","Для этой области пока нет материалов") : null;
    const reason=rawId && !base ? !selected.available ? "missing" : !ordinaryMaterial(selected) ? "kind" : !real || !materialArea(selected,id,partId) ? "area" : "theme" : null;
    return {rawId,base,reason,unavailable:Boolean(reason),missing:reason==="missing",presence,scenes};
  }
  function areaMessage(context, value) {
    return `${!value.base ? `<span>${designText("design.canvas.noBase","Основа не выбрана")}</span><small>${designText("design.canvas.chooseBase","Выберите вариант или работающий образец")}</small>` : ""}${value.unavailable ? `<small>${designText("design.canvas.baseUnavailable","Выбранная основа недоступна")}</small>` : ""}${context.readonly && value.missing ? `<small>${designText("design.canvas.unavailable","Материал недоступен")}</small>` : ""}${value.presence ? `<small>${value.presence}</small>` : ""}`;
  }
  const ordinaryUnavailable = effective => effective.reason==="theme" ? "Выбранный образец недоступен для этой темы" : "Выбранный образец недоступен";
  const ordinaryUnavailableKey = effective => effective.reason==="theme" ? "design.sample.unavailableTheme" : "design.sample.unavailable";
  function assemblyContext(context) {return Boolean(context.dialog && ["preview","library"].includes(context.view) && !context.dialog.inspection);}
  function ordinaryBusy() {return Boolean(ordinaryPending && isContextCurrent(ordinaryPending.context));}
  function viewIdentity(context) {
    return JSON.stringify([context.binding,context.taskId,context.epoch,context.origin,context.readonly,context.savedId,context.view,context.screenId,context.theme,context.dialog?.materialId,context.dialog?.inspection?.previewId,context.dialog?.inspection?.kind]);
  }
  function syncContext() {
    if(contextOwner!==host.activeOwner){invalidateContext();contextOwner=host.activeOwner;panelContexts.delete(roots.left);panelContexts.delete(roots.right);}
    const identity=viewIdentity(readContext());if(contextIdentity && contextIdentity!==identity)invalidateContext();contextIdentity=identity;
  }
  function captureContext(origin) {syncContext();return {...readContext(origin),generation};}
  function isContextCurrent(context) {
    syncContext();
    if(!active || host.activeOwner!==context.owner || owner!==context.owner || epoch!==context.epoch || taskId!==context.taskId || generation!==context.generation || JSON.stringify(binding())!==JSON.stringify(context.binding))return false;
    if(context.dialog && (!modal.open || modalView!==context.dialog))return false;
    const fresh=readContext(context.dialog || {origin:context.origin,savedId:context.savedId,view:context.view});
    return fresh.screenId===context.screenId && fresh.theme===context.theme && fresh.available===context.available;
  }
  function isWritableContext(context, id, partId) {return isContextCurrent(context) && (!modal.open || context.dialog===modalView) && context.origin==="current" && !context.readonly && context.view!=="inspection" && !context.dialog?.inspection && (id===undefined || hasRealArea(readContext(context.dialog || {origin:"current"}),id,partId));}
  function stampControls() {
    syncContext();
    const previous=panelContexts.get(roots.right);
    // Dialog/navigation changes invalidate answer operations. Render fresh panel
    // controls too, instead of rebinding an old question button to the new epoch.
    if(previous && previous.generation!==generation && samePanelContext(previous,panelContext()))renderRight();
    for(const root of [...Object.values(roots),...(modal.open && modalView ? [modal] : [])]){
      const context=captureContext(root===modal ? modalView : {origin:"current",view:"canvas"});
      for(const node of root.querySelectorAll("button,input,select,textarea")){
        controlContexts.set(node,context);
        // Background canvas updates may occur while a modal owns input. On
        // return, recompute scene availability without rebuilding the canvas.
        if(node.hasAttribute("data-ud-scene-select")){
          const row=node.closest("[data-ud-scene]");
          if(!row){node.disabled=true;continue;}
          const item=resolveDescriptor(context,row.dataset.udSceneSource,node.dataset.udSceneSelect);
          node.disabled=!sceneControlItem(node,context) || !isWritableContext(context,item.screenId,item.partId) || sceneBusy();
        }
        if(node.hasAttribute("data-ud-sample-apply") || node.hasAttribute("data-ud-working-preview")){
          const registered=sampleControls.get(node),fresh=readContext(context.dialog || context);
          node.disabled=!sampleControl(node) || !registered?.target || !isWritableContext(context,registered.target) || ordinaryBusy() ||
            (node.hasAttribute("data-ud-sample-apply") && !ordinarySample(fresh,resolveDescriptor(fresh,"working-preview",registered.id),registered.target));
        }
      }
    }
  }
  function liveControl(node) {const context=controlContexts.get(node);return Boolean(node?.isConnected && (modal.contains(node) || Object.values(roots).some(root=>root.contains(node))) && context && isContextCurrent(context));}
  function ownsNative(session) {
    const context=session?.context;
    return Boolean(context && active && host.activeOwner===owner && context.owner===owner && context.epoch===epoch && context.taskId===taskId && JSON.stringify(context.binding)===JSON.stringify(binding()));
  }
  function nativeIdentity(context,item) {
    return JSON.stringify([context.binding,context.taskId,context.epoch,context.generation,context.view,context.origin,context.readonly,context.savedId,context.screenId,context.theme,item.id,item.kind || null,item.source,context.dialog?.inspection?.originContext?.theme]);
  }
  function nativeLive(session) {
    return nativeView===session && ownsNative(session) && isContextCurrent(session.context) && session.frame.isConnected && modal.contains(session.frame) &&
      modal.querySelector('[data-ud-working-frame]')===session.frame && session.identity===nativeIdentity(readContext(modalView),session.item);
  }
  function ownsNativeForRetirement(session) {
    const context=session?.context,frame=session?.frame;
    // Project-opened is delivered after preload has committed its new binding.
    // The old renderer still owns this sender/frame until close deactivates it.
    // Capture that ownership now; never grant it to an asynchronous callback.
    return Boolean(context && nativeView===session && active && host.activeOwner===owner && context.owner===owner &&
      context.epoch===epoch && context.taskId===taskId && context.dialog===modalView && frame.isConnected &&
      modal.contains(frame) && modal.querySelector('[data-ud-working-frame]')===frame);
  }
  function stopWorkingFrame(alreadyClosed=false) {
    const previous=nativeView,retiringOwnFrame=ownsNativeForRetirement(previous);nativeView=null;
    previous?.observer?.disconnect();previous?.unsubscribe?.();previous?.removeListeners?.();modal._previewResizeObserver=null;
    // Send close now, while this renderer still owns the sender. Never send a
    // delayed compensating close from an obsolete open/close continuation.
    if(previous && !alreadyClosed && retiringOwnFrame)requestNativeClose(previous,true);
    return nativeClosing;
  }
  function requestNativeClose(session,retiringOwnFrame=false) {
    if(session.closeRequested || (!retiringOwnFrame && !ownsNative(session)))return;
    session.closeRequested=true;nativeClosingContext=session.context;
    try {nativeClosing=Promise.resolve(api.closeWorkingPreview()).then(()=>null,value=>value);}catch(value){nativeClosing=Promise.resolve(value);}
  }
  function renderNativeError(session) {
    if(!nativeLive(session))return;
    const errorBlock=modal.querySelector('[data-ud-native-error]'),retry=modal.querySelector('[data-ud-action="inspection-retry"]');
    if(errorBlock){
      if(session.error){
        const {diagnostic,detail}=designReadDiagnostic(session.error);
        setDesignMessage(errorBlock,"design.preview.openFailed","Не удалось открыть образец: {detail}",
          {detail},session.cancelled?{detail:"design.preview.openCancelled"}:null);
        if(!session.cancelled)errorBlock.title=diagnostic;
        else errorBlock.removeAttribute("title");
      }else{
        errorBlock.replaceChildren();
        errorBlock.removeAttribute("title");
      }
    }
    if(retry){retry.hidden=!session.error;retry.disabled=Boolean(modalView.inspection?.returnPending);}
  }
  function startWorkingFrame(item) {
    const frame=modal.querySelector('[data-ud-working-frame]'),context=captureContext(modalView),barrier=nativeClosing,closingContext=nativeClosingContext;
    const session={context,frame,item,identity:nativeIdentity(context,item),running:false,pending:false,ready:false,error:null};nativeView=session;
    const fail=(value,cancelled=false)=>{
      if(!nativeLive(session))return;
      session.running=false;session.error=value?.message || String(value);
      session.cancelled=cancelled;
      // A rejected bounds update or commit-before-error may leave a native
      // document alive. Clean up only this still-owned view, never a late one.
      if(session.sentOpen){requestNativeClose(session);session.observer.disconnect();session.unsubscribe?.();session.removeListeners?.();}
      renderNativeError(session);
    };
    const place=()=>{
      if(!nativeLive(session) || !session.ready || session.error)return;
      if(session.pending){session.needsPlace=true;return;}
      const box=frame.getBoundingClientRect();if(box.width<1 || box.height<1)return;
      const bounds={x:box.x,y:box.y,width:box.width,height:box.height};
      if(session.running && JSON.stringify(bounds)===JSON.stringify(session.bounds))return;
      session.pending=true;session.needsPlace=false;
      Promise.resolve().then(()=>{
        if(!nativeLive(session))return null;
        session.sentOpen=true;
        return api.openWorkingPreview({taskId:context.taskId,previewId:item.id,bounds});
      }).then(result=>{
        if(!nativeLive(session))return;
        if(result?.opened!==true){fail(result?.message || 'Открытие образца отменено',!result?.message);return;}
        session.running=true;session.bounds=bounds;
      }).catch(fail).finally(()=>{
        session.pending=false;
        if(nativeLive(session) && session.needsPlace && !session.error)place();
      });
    };
    session.place=place;
    session.unsubscribe=api.subscribePreviewClosed(()=>{if(nativeLive(session) && session.running)closeModal(true);});
    session.observer=new ResizeObserver(place);session.observer.observe(frame);modal._previewResizeObserver=session.observer;
    window.addEventListener('resize',place);document.addEventListener('scroll',place,true);
    session.removeListeners=()=>{window.removeEventListener?.('resize',place);document.removeEventListener?.('scroll',place,true);};
    barrier.then(value=>{if(!nativeLive(session))return;if(value && samePanelContext(closingContext,context)){fail(value);return;}session.ready=true;place();});
  }
  function displayScreens(context = readContext({origin:"current",view:"canvas"})) {
    const current=context.screens,layouts=detail?.canvas?.layouts||[],screens=current.map(item=>({...item,parts:[...(item.parts||[])]}));
    for(const group of layouts.filter(item=>item.id.startsWith("screen-")&&!item.visualParentGroupId)) {
      const id=group.id.slice(7);let screen=screens.find(item=>item.id===id);
      if(!screen){screen={id,title:group.title||id,parts:[],retained:true};screens.push(screen);}
      for(const part of layouts.filter(item=>item.visualParentGroupId===group.id)) {
        const prefix=part.id.startsWith("part-") ? `part-${id.length}-${id}-` : group.id+"-";
        if(!part.id.startsWith(prefix))continue;const partId=part.id.slice(prefix.length);
        if(!screen.parts.some(item=>item.id===partId))screen.parts.push({id:partId,title:part.title||partId,retained:true});
      }
    }
    return screens;
  }
  const screen = () => displayScreens().find(item => item.id === screenId) || displayScreens()[0];
  const draft = () => {
    const key = `${bindingId()}/${taskId}/${role}`;
    if (!localDrafts.has(key)) localDrafts.set(key, structuredClone(state()?.chats[role]?.draft || {text: "", materialIds: []}));
    return localDrafts.get(key);
  };
  const routeKey = () => `vsc-workspace-route-v2:${bindingId()}:ui-design`;
  const capture = () => ({taskId, role, mode, screenId});
  function persist() {try {localStorage.setItem(routeKey(), JSON.stringify(capture()));} catch {}}
  function remembered() {try {return JSON.parse(localStorage.getItem(routeKey()) || "null") || {};} catch {return {};}}
  async function prepare(route = {}, isCurrent = () => true) {
    const saved = {...remembered(), ...route}, data = await api.overview(); if (!isCurrent()) return null;
    const nextTaskId = saved.taskId || data.tasks.find(item => !item.error)?.taskId;
    const task = nextTaskId ? await api.detail(nextTaskId) : null;
    return isCurrent() ? {overview: data, detail: task, route: saved} : null;
  }
  async function activate(route = {}, prepared) {
    execution=null;executionRead=null;executionReadAgain=false;executionSequence++;
    invalidateContext();stopWorkingFrame();
    const currentEpoch = ++epoch,projectId=bindingId(); active = true; error = "";
    owner = host.activate("ui-design", {chatLabel: "UI-дизайн · ассистент и работники"});
    const activationOwner=owner,activationBinding=binding(),isCurrent=()=>active && currentEpoch===epoch && projectId===bindingId() && host.activeOwner===activationOwner && owner===activationOwner && JSON.stringify(binding())===JSON.stringify(activationBinding);
    for (const [key, root] of Object.entries(roots)) root.classList.add("ui-design-root", `ui-design-${key}`);
    if (!prepared) prepared = await prepare(route,isCurrent);
    if (!isCurrent() || !prepared) return false;
    overview = prepared.overview; detail = prepared.detail; confirmedDetail++; taskId = state()?.taskId || null;
    newSettings = structuredClone(overview.defaults); newTitle=""; role = prepared.route.role in roles ? prepared.route.role : "advisor";
    mode = prepared.route.mode === "detailed" ? "detailed" : "compact"; screenId = prepared.route.screenId || state()?.screens[0]?.id || null;
    render(); persist(); unsubscribe?.(); unsubscribe = api.subscribe(value => {
      if (!active || value.projectId !== bindingId()) return;
      void refreshExecution();if(value.taskId&&value.taskId!==taskId)return;
      const context=captureContext();clearTimeout(refreshTimer); refreshTimer = setTimeout(() => {if(isContextCurrent(context))void refresh().catch(value=>{if(isContextCurrent(context))showError(value);});}, 60);
    });
    void refreshExecution();return true;
  }
  async function close() {
    if (!active) return;
    const draftSave=saveDraft().catch(()=>{}),oldVoice=voice;voice=null;invalidateContext();stopWorkingFrame();active = false; epoch++; loading++; unsubscribe?.(); unsubscribe = null;
    clearTimeout(draftTimer); clearTimeout(refreshTimer);
    closeModal();
    if (host.activeOwner === owner) for (const [key, root] of Object.entries(roots)) root.classList.remove("ui-design-root", `ui-design-${key}`);
    host.deactivate(owner); owner = null;
    await Promise.allSettled([draftSave,oldVoice?.destroy?.()]);
  }
  async function refresh(nextTaskId = taskId) {
    if (!active) return;
    const context=captureContext(), token = ++loading, projectId = bindingId(), data = await api.overview();
    if(token!==loading || !isContextCurrent(context))return;
    const nextDetail = nextTaskId ? await api.detail(nextTaskId) : null;
    if (!isContextCurrent(context) || token !== loading || projectId !== bindingId() || (nextDetail && nextDetail.state?.taskId!==nextTaskId)) return;
    if(nextTaskId!==taskId){invalidateContext();stopWorkingFrame();if(modal.open)closeModal();newSettings=structuredClone(data.defaults);newTitle="";}
    overview = data; detail = nextDetail; confirmedDetail++; taskId = state()?.taskId || null;
    if (!displayScreens().some(item => item.id === screenId)) screenId = state()?.screens[0]?.id || null;
    syncContext();render(); persist(); if (modal.open) renderModal();
  }
  function showError(value) {error = value?.message || String(value); if (active) renderRight();}
  async function command(request, context = captureContext(), resultGuard = () => true) {
    if(!isContextCurrent(context) || !resultGuard())return null;
    const writable=()=>{
      if(!isWritableContext(context))return false;
      const fresh=readContext(context.dialog || {origin:"current",view:"canvas"});
      if(request.type==="select")return applicableMaterial(fresh,resolveDescriptor(fresh,"material",request.materialId));
      if(request.type==="select-working-preview")return hasRealArea(fresh,request.screenId) && (!request.previewId || ordinarySample(fresh,resolveDescriptor(fresh,"working-preview",request.previewId),request.screenId));
      if(request.type==="theme")return assemblyContext(context) && hasRealArea(fresh,context.screenId) && (request.value==="base" || fresh.themes.some(item=>item.id===request.value));
      if(request.type==="scene"){const item=resolveDescriptor(fresh,"scene",request.materialId);return item.available && item.kind==="scene" && hasRealArea(fresh,item.screenId,item.partId) && sceneThemeCompatible(fresh,item);}
      return true;
    };
    if(["select","select-working-preview","theme","scene"].includes(request.type)) {
      if(!writable())return null;
    }
    if(request.type==="base" && (!assemblyContext(context) || !context.saved || request.demonstrationId!==context.savedId))return null;
    const selecting=["select","select-working-preview"].includes(request.type);
    if(selecting && ordinaryBusy())return null;
    const pending=selecting ? {context} : null;
    if(pending)ordinaryPending=pending;
    const token=++loading;
    try {
      const next=await api.command({...request,taskId:context.taskId});
      if(token!==loading || !isContextCurrent(context) || !resultGuard() || next?.state?.taskId!==context.taskId)return null;
      if(["select","select-working-preview","theme","scene"].includes(request.type) && !writable())return null;
      detail=next;confirmedDetail++;syncContext();render();if(modal.open)renderModal();return next;
    } catch(value) {if(request.type==="answer"||request.type==="settings"&&context.dialog?.kind==="models")throw value;if(token===loading && isContextCurrent(context)){if(request.type==="assign"){if(resultGuard())throw value;return null;}if(request.type==="send")throw value;showError(value);}return null;}
    finally {if(pending && ordinaryPending===pending){const live=isContextCurrent(context);ordinaryPending=null;if(live)renderOrdinaryState();}}
  }
  function sceneBusy() {return Boolean(scenePending && isContextCurrent(scenePending.context));}
  // Only markup creation registers assignment controls; generic restamping
  // cannot authorize a clone or reinserted controls from an earlier panel.
  function registerAssignmentPanel(context, materialId) {
    if(!assignmentIdentity || assignmentIdentity.materialId!==materialId || !isContextCurrent(assignmentIdentity.context)){
      assignmentIdentity={context,materialId};assignmentPending=null;assignmentError=null;
    }
    assignmentPanel={context,identity:assignmentIdentity,materialId,root:roots.right,
      button:roots.right.querySelector('[data-ud-action="assign"]'),
      screen:roots.right.querySelector('[data-ud-assign-screen]'),part:roots.right.querySelector('[data-ud-assign-part]'),
      comment:roots.right.querySelector('[data-ud-comment-material]')};
    if(assignmentPanel.button)assignmentPanel.button.disabled=Boolean(assignmentPending);
  }
  function assignmentControls(node) {
    const panel=assignmentPanel;
    if(!panel || ![panel.button,panel.screen,panel.part].includes(node) || !panel.materialId || panel.materialId!==selected ||
      panel.identity!==assignmentIdentity || !isWritableContext(panel.context) || !samePanelContext(panelContexts.get(panel.root),panel.context))return null;
    for(const [control,selector] of [[panel.button,'[data-ud-action="assign"]'],[panel.screen,'[data-ud-assign-screen]'],[panel.part,'[data-ud-assign-part]'],[panel.comment,'[data-ud-comment-material]']]){
      const context=controlContexts.get(control);
      if(!control || panel.root.querySelector(selector)!==control || !panel.root.contains(control) || !liveControl(control) ||
        !availablePanelControl(control,panel.root) || !samePanelContext(context,panel.context) || context.generation!==panel.context.generation)return null;
    }
    if(panel.comment.dataset.udCommentMaterial!==panel.materialId || panel.button.dataset.udId || panel.button.closest('[data-ud-material]'))return null;
    return panel;
  }
  function assignmentTarget(operation) {
    const fresh=readContext({origin:"current",view:"canvas"}),target=fresh.screens.find(item=>item.id===operation.screenId);
    return Boolean(fresh.taskId && state()?.taskId===fresh.taskId && fresh.materials.some(item=>item.id===operation.materialId) &&
      target && (operation.partId===null || (target.parts || []).some(part=>part.id===operation.partId)));
  }
  function liveAssignment(operation) {
    return assignmentPending===operation && assignmentIdentity===operation.identity && selected===operation.materialId &&
      isWritableContext(operation.context) && assignmentTarget(operation);
  }
  function reportAssignment(operation, message) {
    if(!liveAssignment(operation))return;
    assignmentError={identity:operation.identity,message};renderRight();
  }
  async function assignMaterial(button) {
    const panel=assignmentControls(button);
    if(!panel || button!==panel.button || assignmentPending)return;
    // Capture literal live values before renderRight or any asynchronous work.
    const operation={context:panel.context,identity:panel.identity,materialId:panel.materialId,
      screenId:panel.screen.value,partId:panel.part.value==="" ? null : panel.part.value,revision:confirmedDetail};
    if(!assignmentTarget(operation) || !assignmentControls(button))return;
    assignmentPending=operation;assignmentError=null;button.disabled=true;
    const resultGuard=()=>liveAssignment(operation) && confirmedDetail===operation.revision;
    try {
      await command({type:"assign",materialId:operation.materialId,screenId:operation.screenId,partId:operation.partId},operation.context,resultGuard);
    }catch(value){
      if(!resultGuard())return;
      const message=`Не удалось назначить область: ${value?.message || String(value)}`;
      reportAssignment(operation,message);
      // A failed command may have committed. Confirm only with a fresh guarded
      // read; neither the requested values nor a failed read are persisted fact.
      const token=++loading;
      try{
        const next=await api.detail(operation.context.taskId);
        if(token!==loading || !resultGuard())return;
        if(next?.state?.taskId!==operation.context.taskId)throw Error("Ответ относится к другой задаче.");
        detail=next;confirmedDetail++;syncContext();render();
      }catch(failure){
        if(token===loading && resultGuard())reportAssignment(operation,`${message}. Не удалось подтвердить состояние после ошибки: ${failure?.message || String(failure)}. Показано последнее подтверждённое состояние.`);
      }
    }finally{
      if(assignmentPending===operation){
        const live=liveAssignment(operation);assignmentPending=null;
        if(live && assignmentPanel?.identity===operation.identity && assignmentPanel.button?.isConnected)assignmentPanel.button.disabled=false;
      }
    }
  }
  function sceneActionKey(context, area, source, id) {return JSON.stringify([surfaceContextKey(context),area,source,id]);}
  function registerSceneControls(root, surface=root) {
    const context=captureContext(surface===modal ? modalView : {origin:"current",view:"canvas"}),renderToken={};
    sceneSurfaces.set(surface,renderToken);
    // Called immediately after renderer markup creation, never by restamping.
    for(const node of root.querySelectorAll("[data-ud-scene-select],[data-ud-scene-open]")){
      const row=node.closest("[data-ud-scene]");
      if(row)sceneControls.set(node,{root:surface,renderToken,context,id:node.dataset.udSceneSelect ?? node.dataset.udSceneOpen,source:row.dataset.udSceneSource,area:row.dataset.udSceneArea,origin:context.origin,savedId:context.savedId,readonly:context.readonly});
    }
  }
  function sceneControlItem(node, context) {
    const registered=sceneControls.get(node),row=node.closest("[data-ud-scene]");
    if(!registered || sceneSurfaces.get(registered.root)!==registered.renderToken || !row || !node.isConnected || !registered.root.contains(node) || (registered.root===modal && context.dialog!==modalView) ||
      registered.id!==node.dataset.udSceneSelect || registered.id!==row.dataset.udScene || registered.source!==row.dataset.udSceneSource || registered.area!==row.dataset.udSceneArea ||
      registered.origin!==context.origin || registered.savedId!==context.savedId || registered.readonly!==context.readonly)return null;
    const fresh=readContext(context.dialog || {origin:context.origin,savedId:context.savedId,readonly:context.readonly,view:context.view});
    const item=resolveDescriptor(fresh,"scene",registered.id);
    if(!item.available || item.kind!=="scene" || item.source!==registered.source || !hasRealArea(fresh,item.screenId,item.partId) || `${item.screenId}/${item.partId || "whole"}`!==registered.area)return null;
    return readSceneArea(fresh,item.screenId,item.partId).available.find(value=>value.id===item.id && value.source===item.source) || null;
  }
  function liveScene(operation) {return scenePending===operation && isContextCurrent(operation.context);}
  function sceneStillAvailable(operation) {
    const {context,id,source,area}=operation,fresh=readContext(context.dialog || {origin:"current",view:"canvas"}),item=resolveDescriptor(fresh,"scene",id);
    return isWritableContext(context,item.screenId,item.partId) && item.available && item.kind==="scene" && item.source===source && `${item.screenId}/${item.partId || "whole"}`===area &&
      readSceneArea(fresh,item.screenId,item.partId).available.some(value=>value.id===id && value.source===source);
  }
  function renderSceneState() {renderCanvas();if(modal.open)renderModal();}
  async function changeScene(node) {
    const enabled=Boolean(node.checked),context=controlContexts.get(node),registered=sceneControls.get(node);
    if(!context || !registered || !liveControl(node))return;
    const item=sceneControlItem(node,context);
    // Restore even a synthetic toggle on a disabled/readonly live checkbox.
    node.checked=Boolean(item?.checked);
    if(!item || !isWritableContext(context,item.screenId,item.partId) || sceneBusy())return;
    const operation={context,...registered,pending:true,revision:confirmedDetail};
    operation.key=sceneActionKey(context,operation.area,operation.source,operation.id);
    scenePending=operation;sceneActions.set(operation.key,operation);
    ++loading; // Invalidate reads started before this mutation.
    try {
      renderSceneState();
      if(!liveScene(operation) || !sceneStillAvailable(operation))return;
      const next=await api.command({taskId:context.taskId,type:"scene",materialId:operation.id,enabled});
      // A newer accepted read wins; a background read alone doesn't cancel busy.
      if(!liveScene(operation) || !sceneStillAvailable(operation) || confirmedDetail!==operation.revision || next?.state?.taskId!==context.taskId)return;
      detail=next;confirmedDetail++;++loading;syncContext();
      if(liveScene(operation))renderSceneState();
    } catch(value) {
      if(liveScene(operation)){
        operation.error=value?.message || String(value);
        renderSceneState();
      }
    } finally {
      const live=liveScene(operation);
      if(scenePending===operation)scenePending=null;
      operation.pending=false;
      if(live && isContextCurrent(context)){
        renderSceneState();
        if(!isContextCurrent(context))return;
        const replacement=[...operation.root.querySelectorAll("[data-ud-scene-select]")].find(control=>{
          const identity=sceneControls.get(control);
          return identity?.id===operation.id && identity.source===operation.source && identity.area===operation.area &&
            liveControl(control) && sceneControlItem(control,controlContexts.get(control)) && availablePanelControl(control,operation.root) && (!control.getClientRects || control.getClientRects().length>0);
        });
        replacement?.focus({preventScroll:true});
      }
    }
  }
  function registerOrdinaryControls(root) {
    const context=captureContext(root===modal ? modalView : {origin:"current",view:"canvas"});
    for(const list of root.querySelectorAll(".ui-design-sample-list")){
      const renderToken={};sampleSurfaces.set(list,renderToken);
      for(const node of list.querySelectorAll("[data-ud-sample-open],[data-ud-sample-apply]")){
        const row=node.closest("[data-ud-sample]");
        sampleControls.set(node,{context,root,list,renderToken,id:row.dataset.udSample,target:row.dataset.udSampleScreen || null,action:node.hasAttribute("data-ud-sample-open") ? "open" : "apply"});
      }
    }
    const select=root===modal && root.querySelector("[data-ud-working-preview]");
    if(select)sampleControls.set(select,{context,root,target:context.screenId,action:"select"});
  }
  function sampleControl(node) {
    const registered=sampleControls.get(node);
    if(!registered || !liveControl(node) || !isContextCurrent(registered.context) || !registered.root.contains(node) ||
      (registered.root===modal && registered.context.dialog!==modalView))return null;
    if(registered.action==="select")return node===modal.querySelector("[data-ud-working-preview]") ? registered : null;
    const row=node.closest("[data-ud-sample]"),attribute=registered.action==="open" ? "udSampleOpen" : "udSampleApply";
    return row && registered.list.isConnected && registered.root.contains(registered.list) && node.closest(".ui-design-sample-list")===registered.list && sampleSurfaces.get(registered.list)===registered.renderToken && registered.list.contains(node) && row.dataset.udSample===registered.id &&
      node.dataset[attribute]===registered.id && (row.dataset.udSampleScreen || null)===registered.target ? registered : null;
  }
  function openOrdinary(node) {
    const registered=sampleControl(node);if(!registered || registered.action!=="open")return;
    const {context,id,target}=registered,fresh=readContext(context.dialog || context),item=resolveDescriptor(fresh,"working-preview",id);
    if(!item.available || item.kind==="scene" || (item.screenId && item.screenId!==target)){
      appendUnavailableMaterial(node.closest("[data-ud-sample]"));return;
    }
    openInspection({previewId:id,kind:item.kind,source:"working-preview",context,opener:node});
  }
  const liveOrdinary = operation => ordinaryPending===operation && isContextCurrent(operation.context);
  function ordinaryStillAvailable(operation) {
    const {context,target,id}=operation,fresh=readContext(context.dialog || context);
    return Boolean(target && isWritableContext(context,target) && (!id || ordinarySample(fresh,resolveDescriptor(fresh,"working-preview",id),target)));
  }
  function renderOrdinaryState() {renderCanvas();if(modal.open)renderModal();}
  const ownPreviewKey = (context, key) => Object.prototype.hasOwnProperty.call(context.assembly?.previewSelections || {},key);
  function clearContextCurrent(operation) {
    const context=operation.context,fresh=readContext(context.dialog);
    return isContextCurrent(context) && context.dialog && context.view==="preview" && context.dialog.kind==="preview" &&
      fresh.view===context.view && fresh.origin===context.origin && fresh.readonly===context.readonly && fresh.savedId===context.savedId &&
      !fresh.inspection && !context.inspection && ordinaryStillAvailable(operation);
  }
  const liveClear = operation => ordinaryPending===operation && clearContextCurrent(operation);
  function finishOrdinary(operation) {
    const {context,target,id}=operation,current=()=>operation.clearing ? clearContextCurrent(operation) : isContextCurrent(context),live=liveOrdinary(operation) && current();
    if(ordinaryPending===operation)ordinaryPending=null;
    if(!live || !current())return;
    const restoreFocus=operation.focused && (document.activeElement===operation.opener || !document.activeElement || document.activeElement===document.body);
    renderOrdinaryState();
    if(restoreFocus && current()){
      const replacement=[...operation.root.querySelectorAll("[data-ud-sample-apply],[data-ud-working-preview]")].find(control=>{
        const value=sampleControl(control);
        return value?.action===operation.action && value.target===target && (operation.action==="select" || value.id===id) &&
          availablePanelControl(control,operation.root) && (!control.getClientRects || control.getClientRects().length>0);
      });replacement?.focus({preventScroll:true});
    }
  }
  function reportClear(operation, message) {
    if(!liveClear(operation))return;
    ordinaryResult={context:operation.context,target:operation.target,message};renderOrdinaryState();
  }
  const ordinaryErrorMessage = value => value?.message || String(value);
  function reportUnconfirmedClear(operation, failure) {
    reportClear(operation,`Не удалось подтвердить состояние после ошибки: ${ordinaryErrorMessage(failure)}. Показано последнее подтверждённое состояние.`);
  }
  async function confirmOrdinaryClear(operation) {
    if(!liveClear(operation))return {confirmed:false};
    const context=operation.context,token=++loading,revision=confirmedDetail;
    try {
      const next=await api.detail(context.taskId);
      if(!liveClear(operation))return {confirmed:false};
      if(token!==loading)return {confirmed:confirmedDetail!==revision};
      if(next?.state?.taskId!==context.taskId)throw Error("Ответ относится к другой задаче.");
      detail=next;confirmedDetail++;syncContext();
      return {confirmed:liveClear(operation)};
    }catch(value){
      if(!liveClear(operation))return {confirmed:false};
      // A superseded rejection is no fresher than a superseded response.
      // Classify a newer accepted detail, never this old read's error/cache.
      if(token!==loading)return {confirmed:confirmedDetail!==revision};
      return {confirmed:false,error:value};
    }
  }
  async function clearOrdinaryKey(operation, key) {
    if(!liveClear(operation))return false;
    const revision=confirmedDetail;++loading;
    const next=await api.command({taskId:operation.context.taskId,type:"select-working-preview",previewId:null,screenId:key});
    if(!liveClear(operation))return false;
    if(next?.state?.taskId!==operation.context.taskId)throw Error("Ответ относится к другой задаче.");
    ++loading; // Reads started before this ACK cannot replace its commit.
    if(confirmedDetail===revision){
      detail=next;confirmedDetail++;syncContext();
    }else {
      // A refresh accepted during the command may have read BEFORE its
      // commit. Preserve it over the late ACK, then confirm AFTER that ACK.
      const result=await confirmOrdinaryClear(operation);
      if(!liveClear(operation))return false;
      if(!result.confirmed){reportUnconfirmedClear(operation,result.error || "Свежее чтение ещё не подтверждено");return false;}
    }
    if(liveClear(operation))renderOrdinaryState();
    return liveClear(operation);
  }
  async function recoverOrdinaryClear(operation, failure) {
    if(!liveClear(operation))return;
    const result=await confirmOrdinaryClear(operation);
    if(!liveClear(operation))return;
    if(!result.confirmed){reportUnconfirmedClear(operation,result.error || failure);return;}
    const fresh=readContext(operation.context.dialog),own=ownPreviewKey(fresh,operation.target),whole=ownPreviewKey(fresh,"whole");
    if(!own && !whole)reportClear(operation,`Выбор очищен; при выполнении возникла ошибка: ${ordinaryErrorMessage(failure)}`);
    else {
      const facts=[...(operation.target!=="whole" ? [own ? "Выбор этого экрана сохранён" : "Выбор этого экрана снят"] : []),whole ? "Образец задачи остаётся выбран" : "Выбор образца задачи снят"];
      reportClear(operation,`Не удалось полностью вернуться к сборке: ${ordinaryErrorMessage(failure)}. ${facts.join(". ")}`);
    }
  }
  async function clearOrdinary(node) {
    const registered=sampleControl(node);
    if(!registered || registered.action!=="select")return;
    const {context,target}=registered;restoreOrdinarySelector(context);
    if(!context.dialog || context.view!=="preview" || !target || !isWritableContext(context,target) || ordinaryBusy())return;
    const operation={context,target,id:null,clearing:true,action:"select",root:registered.root,opener:node,focused:document.activeElement===node};
    ordinaryPending=operation;ordinaryResult=null;++loading;
    try {
      renderOrdinaryState();
      if(!liveClear(operation))return;
      if(target!=="whole" && ownPreviewKey(readContext(context.dialog),target)){
        if(!await clearOrdinaryKey(operation,target))return;
      }
      if(!liveClear(operation))return;
      if(ownPreviewKey(readContext(context.dialog),"whole")){
        if(!await clearOrdinaryKey(operation,"whole"))return;
      }
      if(!liveClear(operation))return;
      const fresh=readContext(context.dialog);
      if(ownPreviewKey(fresh,target) || ownPreviewKey(fresh,"whole"))reportClear(operation,"Выбор образца изменился. Сборка изображений не подтверждена.");
    }catch(value){if(liveClear(operation))await recoverOrdinaryClear(operation,value);}
    finally {finishOrdinary(operation);}
  }
  async function applyOrdinary(node, previewId) {
    if(!previewId)return;
    const registered=sampleControl(node);if(!registered || !["apply","select"].includes(registered.action))return;
    const {context,target}=registered;
    // Browser value is a request, never a confirmed selection.
    restoreOrdinarySelector(context);
    if(registered.action==="select" && !assemblyContext(context))return;
    if(registered.action==="apply" && previewId!==registered.id)return;
    if(!target || !isWritableContext(context,target) || ordinaryBusy())return;
    const operation={context,target,id:previewId,revision:confirmedDetail,opener:node,focused:document.activeElement===node,action:registered.action,root:registered.root};
    if(!ordinaryStillAvailable(operation))return;
    ordinaryPending=operation;ordinaryResult=null;++loading;
    try {
      renderOrdinaryState();
      if(!liveOrdinary(operation) || !ordinaryStillAvailable(operation))return;
      const next=await api.command({taskId:context.taskId,type:"select-working-preview",previewId,screenId:target});
      if(!liveOrdinary(operation) || !ordinaryStillAvailable(operation) || confirmedDetail!==operation.revision || next?.state?.taskId!==context.taskId)return;
      detail=next;confirmedDetail++;++loading;syncContext();
      if(liveOrdinary(operation))renderOrdinaryState();
    } catch(value) {if(liveOrdinary(operation))showError(value);}
    finally {finishOrdinary(operation);}
  }
  function restoreOrdinarySelector(context) {
    if(!isContextCurrent(context) || !context.dialog || !["preview","library"].includes(context.view))return;
    const select=modal.querySelector("[data-ud-working-preview]");
    if(select)select.value=effectiveOrdinary(readContext(context.dialog),context.screenId).id || "";
  }
  function checkboxList(values, chosen, name, disabled = false) {return Object.entries(values).map(([value, title]) => `<label><input type="checkbox" name="${name}" value="${value}"${chosen?.includes(value) ? " checked" : ""}${disabled ? " disabled" : ""}>${esc(title)}</label>`).join("");}
  function planMarkup() {
    const plan=state()?.plan, units=Array.isArray(plan?.units) ? plan.units : [];
    if(!units.length)return `<details data-ud-section="p6-plan"><summary>${designText('design.plan.empty','План не задан')}</summary><p>${designText('design.plan.continue','Можно продолжать без плана.')}</p></details>`;
    const accepted=Boolean(plan.acceptedBy && plan.acceptedBy.revision===plan.revision), byId=new Map(units.map(unit=>[unit.screenId,unit]));
    const available=new Set(displayScreens().map(item=>item.id)), job=accepted && state()?.jobs?.find(item=>item.id===plan.acceptedBy.jobId);
    const jobRole=job?.role && (Object.hasOwn(roles,job.role) ? roles[job.role] : job.role);
    return `<details data-ud-section="p6-plan"><summary>${designText('design.plan.count','План · {count}',{count:units.length})} <small>${accepted?designText('design.plan.accepted','Принят'):designText('design.plan.unaccepted','Текущая версия не принята')}</small></summary>
      <div class="ui-design-plan-meta">${designText('design.plan.revision','Ревизия: {revision}',{revision:plan.revision})}${accepted && plan.acceptedBy.jobId ? `<br>${designText('design.plan.approval','Принятие: {job}',{job:plan.acceptedBy.jobId})}${jobRole ? ` · <span class="ui-design-plan-role">${Object.hasOwn(roles,job.role)?designText('design.role.'+job.role,jobRole):esc(jobRole)}</span>` : ""}` : ""}</div>
      <ol>${units.map(unit=>`<li><div class="ui-design-plan-unit"><strong>${esc(unit.title || unit.screenId)}</strong>${unit.purpose ? `<div class="ui-design-plan-purpose">${esc(unit.purpose)}</div>` : ""}
        <small>${unit.dependsOn?.length?designText('design.plan.depends','Зависит от: {screens}',{screens:unit.dependsOn.map(id=>byId.get(id)?.title||id).join(', ')}):designText('design.plan.independent','Без зависимостей')}</small>
        <div class="ui-design-plan-actions"><button data-ud-goto="${esc(unit.screenId)}"${available.has(unit.screenId) ? "" : " disabled"}>${designText('design.plan.go','Перейти')}</button>${!available.has(unit.screenId) ? `<small>${designText("design.canvas.screenUnavailable","Экран ещё недоступен")}</small>` : unit.screenId===screenId ? `<small>${designText('design.plan.current','Текущий')}</small>` : ""}</div></div></li>`).join("")}</ol></details>`;
  }
  function renderLeft() {
    const preserved=captureLocalPanel(roots.left);
    const settings = state()?.settings || newSettings;
    window.SidebarPanels.set(roots.left,`<details data-locale-design-section="task" open><summary>Дизайнерская задача</summary><select data-ud-task aria-label="Сохранённая задача"><option value="">Новая задача</option>${(overview?.tasks || []).map(item => `<option value="${esc(item.taskId)}"${item.taskId === taskId ? " selected" : ""}>${esc(item.title)}${item.error ? " · ошибка чтения" : ""}</option>`).join("")}</select>
      ${!taskId ? `<input data-ud-title value="${esc(newTitle)}" placeholder="Название задачи" aria-label="Название задачи"><label>Начинаем<select data-ud-origin>${options({existing: "Обновить существующий интерфейс", new: "Создать с нуля"}, settings.origin)}</select></label><button class="ui-design-wide" data-ud-action="create">Создать задачу</button>` : `<button class="ui-design-wide" data-ud-action="new">Новая задача</button>`}<div class="ui-design-options"><button data-ud-action="export-task"${taskId ? "" : " disabled"}>Экспорт задачи</button><button data-ud-action="import-task">Импорт</button></div></details>
      ${planMarkup()}<details data-locale-design-section="what" open><summary>Что меняем</summary>${checkboxList(criteria, settings.criteria, "criteria", Boolean(taskId))}<small>${taskId ? "Новые пожелания можно обсудить в чате." : "Настройки сохранятся при создании задачи."}</small>
      <div class="ui-design-options"><button data-ud-owner="user" class="${settings.choiceOwner === "user" ? "active" : ""}" title="Существенный выбор остаётся за вами">Выбираю я</button><button data-ud-owner="advisor" class="${settings.choiceOwner === "advisor" ? "active" : ""}" title="Ассистент выбирает за вас и ведёт порученную работу">Выбирает ассистент</button></div></details>
      <details data-locale-design-section="preferences"><summary>Предпочтения и варианты</summary><small>${esc(settings.preferences.density)} · ${esc(settings.preferences.palette)} · PNG</small><button class="ui-design-wide" data-ud-action="preferences">Быстрые предпочтения</button></details>
      <details data-locale-design-section="materials"><summary>Материалы и генерация</summary><button class="ui-design-wide" data-ud-action="import"${taskId ? "" : " disabled"}>Добавить референсы и описания</button><label><input type="checkbox" data-ud-generation${settings.generation ? " checked" : ""}${taskId ? " disabled" : ""}>Генерация изображений</label><small>Можно работать по тексту, без референсов и генерации.</small></details>
      <details data-locale-design-section="models"><summary>Модели работников</summary><button class="ui-design-wide" data-ud-action="models">Модель и reasoning каждой роли</button></details>
      <details data-locale-design-section="review"><summary>Проверка результата</summary><button class="ui-design-wide" data-ud-action="review-settings">Что и насколько строго проверять</button></details>`,{kind:"ui-design",side:"left",taskSelector:{selector:"[data-ud-task]",newSelector:'[data-ud-action="new"]',ownerKey:JSON.stringify([bindingId(),taskId])}});
    restoreLocalPanel(roots.left,preserved);stampControls();
    localizeDesign(roots.left);
  }
  const materials = (screen, part, context = readContext({origin:"current",view:"canvas"})) => contextMaterials(context).filter(item => baseMaterial(context,item,screen,part));
  function card(item, items = [item], index = 0, compact = false, context = readContext({origin:"current",view:"canvas"})) {
    if(!ordinaryMaterial(item))return "";
    const applied = selectedBase(context,item.screenId,item.partId)?.id===item.id;
    const usable=!context.readonly && applicableMaterial(context,item);
    return `<article class="ui-design-card${applied ? " selected" : ""}" data-ud-material="${esc(item.id)}" data-capsule-id="${esc(item.id)}"><div data-ud-image="${esc(item.id)}" data-ud-image-role="card"></div>
      <div class="ui-design-card-actions">${compact ? `<button class="arrow" data-ud-browse="-1" data-ud-current="${esc(item.id)}" title="Предыдущая картинка">${glyph("previous")}</button>` : ""}
      ${icon("eye", "Быстро посмотреть картинку", "search")}<button class="apply" data-ud-action="apply" title="${usable ? "Применить в текущий предпросмотр" : "Сначала назначьте материал текущему экрану"}"${usable ? "" : " disabled"}>${applied ? designText("design.materialCard.selected","Выбрано") : designText("design.canvas.usePreview","В предпросмотр")}</button>${icon("discuss", "Добавить в текущий чат для обсуждения", "advisor")}
      ${compact ? `<small>${index + 1}/${items.length}</small><button class="arrow" data-ud-browse="1" data-ud-current="${esc(item.id)}" title="Следующая картинка">${glyph("next")}</button>` : ""}${comparableMaterial(item) ? `<label class="ui-design-compare-check" title="Добавить для сравнения"><input type="checkbox" data-ud-compare-select="${esc(item.id)}" aria-label="Сравнить: ${esc(item.title)}"${comparison().has(item.id) ? " checked" : ""}${context.readonly ? " disabled" : ""}>${glyph("compare")}</label>` : ""}</div><small>${esc(item.title)}</small></article>`;
  }
  function screenAreas(screenValue) {
    const parts = screenValue.parts || [], sourceWhole = parts.find(part => part.id === "whole");
    return {whole: {id: "whole", title: sourceWhole?.title || null}, parts: parts.filter(part => part.id !== "whole")};
  }
  function sceneRow(context, row, areaKey) {
    if(!row.available)return `<p class="ui-design-error">${designText("design.canvas.unavailable","Материал недоступен")}</p>`;
    const title=row.title || row.id, incoming=!row.areaKey;
    const action=sceneActions.get(sceneActionKey(context,areaKey,row.source,row.id));
    const pending=Boolean(action?.pending && isContextCurrent(action.context)), failure=action?.error && isContextCurrent(action.context) ? action.error : null;
    const format=row.source==="working-preview" ? "HTML" : String(row.extension || "").replace(/^\./u,"").toUpperCase();
    // The incompatible read-model label describes availability. Keep its real
    // theme visible as well, using the same context's theme naming rules.
    const theme=row.compatible ? row.themeKind : sceneThemeLabel(context,row,true).themeKind;
    const themeLabel=theme==="shared"
      ? designText("design.scene.shared","Общая")
      : theme==="current"
        ? designThemeText("design.scene.currentTheme","Текущая тема: {theme}",context,row)
        : designThemeText("design.scene.fromTheme","Из темы: {theme}",context,row);
    const disabled=!row.compatible || context.readonly || !isWritableContext(context,row.screenId,row.partId) || sceneBusy();
    return `<div class="ui-design-scene-row" data-ud-scene="${esc(row.id)}" data-ud-scene-source="${esc(row.source)}" data-ud-scene-area="${esc(areaKey || "")}" data-ud-scene-origin="${esc(context.origin)}" data-ud-scene-readonly="${context.readonly}" data-ud-scene-saved-id="${esc(context.savedId || "")}"${pending ? ' aria-busy="true"' : ""}>
      <div class="ui-design-scene-text">${incoming ? `<strong>${esc(title)}</strong>` : `<label><input type="checkbox" data-ud-scene-select="${esc(row.id)}" aria-label="${esc(`Включить сцену: ${title}`)}"${row.compatible && row.checked ? " checked" : ""}${disabled ? " disabled" : ""}><span>${esc(title)}</span></label>`}<small>${format ? esc(format) : designText("design.scene.material","Материал")} · ${themeLabel}</small>${incoming ? `<small>${designText("design.scene.assign","Назначьте сцену экрану/части")}</small>` : !row.compatible ? `<small>${designText("design.canvas.sceneThemeUnavailable","Сцена недоступна в текущей теме")}</small>` : ""}${pending ? `<small>${designText("design.canvas.saving","Сохранение…")}</small>` : ""}${failure ? `<div class="ui-design-error">${designText("design.scene.changeFailed","Не удалось изменить сцену: {error}",{error:failure})}</div>` : ""}</div>
      <div class="ui-design-scene-actions"><button data-ud-scene-open="${esc(row.id)}" aria-label="${esc(`Открыть сцену: ${title}`)}">${designText("design.canvas.open","Открыть")}</button></div></div>`;
  }
  function sceneList(context, id, partId) {
    const area=readSceneArea(context,id,partId), count=area.available.length+area.otherThemes.length;
    return `<details class="ui-design-scenes" data-ud-section="${esc(`p6-scenes:${area.key}`)}"><summary>${count ? designText("design.canvas.scenes",`Сцены · включено ${area.checkedIds.size} / доступно ${area.available.length}`,{checked:area.checkedIds.size,available:area.available.length}) : designText("design.canvas.zeroScenes","Сцены · 0")}</summary>${area.warning ? `<p>${esc(area.warning)}</p>` : ""}${area.invalidSelections.some(item=>item.reason==="missing") ? `<p>${designText("design.canvas.unavailable","Материал недоступен")}</p>` : ""}${!count ? `<p>${designText("design.canvas.noScenes","Для этой области сцен пока нет")}</p>` : area.available.map(row=>sceneRow(context,row,area.key)).join("")}${area.otherThemes.length ? `<details class="ui-design-scenes" data-ud-section="${esc(`p6-scenes-other:${area.key}`)}"><summary>${designText("design.canvas.otherThemes",`Другие темы · ${area.otherThemes.length}`,{count:area.otherThemes.length})}</summary>${area.otherThemes.map(row=>sceneRow(context,row,area.key)).join("")}</details>` : ""}</details>`;
  }
  function sceneDiagnostics(context) {
    const invalid=readScenes(context).invalidSelections.filter(area=>!area.real);
    return invalid.length ? `<p>${designText("design.canvas.invalidScenes","Есть недоступные выбранные сцены")}</p>` : "";
  }
  function sceneLists(context) {
    const selectedScreen=context.screens.find(item=>item.id===context.screenId), areas=selectedScreen && screenAreas(selectedScreen);
    return `${context.readonly ? `<p>${designText("design.canvas.readOnlyDemo","Сохранённая демонстрация · только просмотр")}</p>` : ""}${sceneDiagnostics(context)}${context.available && context.assembly && areas ? [areas.whole,...areas.parts].map(area=>`<div class="ui-design-scene-area"><strong>${area.id==="whole"&&!area.title ? designText("design.canvas.whole","Общий вид и стиль") : esc(area.title || area.id)}</strong>${sceneList(context,selectedScreen.id,area.id)}</div>`).join("") : ""}`;
  }
  function ordinaryItems(context,target) {
    const seen=new Set(),items=[];
    for(const value of context.workingPreviews){
      if(!value.id || seen.has(value.id))continue;seen.add(value.id);
      const item=resolveDescriptor(context,"working-preview",value.id);
      if(item.available && item.kind!=="scene" && (!item.screenId || (target && item.screenId===target)))items.push(item);
    }
    return items;
  }
  const sampleTheme = (context,item) => item.themeId==="base" ? "Основная" : context.themes.find(theme=>theme.id===item.themeId)?.title || item.themeId || "Не указана";
  function designThemeText(key,native,context,item){
    const themeKey=item.themeId==="base" ? "design.preview.baseTheme" : !item.themeId ? "design.sample.noTheme" : null;
    return designText(key,native,{theme:sampleTheme(context,item)},themeKey?{theme:themeKey}:null);
  }
  function ordinaryRows(context,target) {
    const items=ordinaryItems(context,target),current=items.filter(item=>item.themeId===context.theme),other=items.filter(item=>item.themeId!==context.theme);
    const effective=effectiveOrdinary(context,target),busy=ordinaryBusy(),real=Boolean(target && hasRealArea(context,target));
    const row=item=>{
      const disabled=!real || context.readonly || context.dialog?.inspection || busy || item.themeId!==context.theme;
      return `<div class="ui-design-sample-row" data-ud-sample="${esc(item.id)}" data-ud-sample-screen="${esc(target || "")}"><div class="ui-design-sample-text"><strong>${esc(item.title || item.id)}</strong><small>${designThemeText("design.canvas.theme","HTML · Тема: {theme}",context,item)}</small>${!item.screenId ? `<small>${designText("design.canvas.taskSample","Для задачи · Для экранов без собственного образца")}</small>` : ""}${item.limitations ? `<small class="ui-design-sample-limitations">${esc(item.limitations)}</small>` : ""}${item.themeId!==context.theme ? `<small>${designThemeText("design.canvas.applyInTheme","Применение доступно в теме {theme}",context,item)}</small>` : ""}${!real ? `<small>${designText("design.canvas.screenUnavailable","Экран ещё недоступен")}</small>` : ""}</div><div class="ui-design-sample-actions"><button data-ud-sample-open="${esc(item.id)}">${designText("design.canvas.open","Открыть")}</button><button data-ud-sample-apply="${esc(item.id)}"${disabled ? " disabled" : ""}>${effective.descriptor?.id===item.id ? designText("design.materialCard.selected","Выбрано") : designText("design.canvas.usePreview","В предпросмотр")}</button></div></div>`;
    };
    return `<div class="ui-design-sample-list"${busy ? ' aria-busy="true"' : ""}>${items.length ? `<strong>${target ? designText("design.sample.forScreen","Работающие образцы · {count}",{count:items.length}) : designText("design.sample.forTask","Работающие образцы задачи · {count}",{count:items.length})}</strong>` : ""}${current.map(row).join("")}${other.length ? `<details class="ui-design-samples-other" data-ud-section="p6-samples-other:${esc(target || "")}/whole"><summary>${designText("design.canvas.otherThemes",`Другие темы · ${other.length}`,{count:other.length})}</summary>${other.map(row).join("")}</details>` : ""}${busy && (!context.dialog || !ordinaryPending.clearing) ? `<small>${ordinaryPending.id ? designText("design.sample.saving","Сохранение образца…") : designText("design.sample.returning","Возврат к сборке…")}</small>` : ""}</div>`;
  }
  function ordinaryOptions(context,target) {
    const effective=effectiveOrdinary(context,target),items=ordinaryItems(context,target).filter(item=>ordinarySample(context,item,target));
    return `<option value=""${effective.id ? "" : " selected"}>Сборка изображений</option>${items.map(item=>`<option value="${esc(item.id)}"${effective.descriptor?.id===item.id ? " selected" : ""}>${esc(item.title || item.id)}</option>`).join("")}${effective.id && !effective.descriptor ? `<option value="${esc(effective.id)}" data-ud-invalid-sample="${effective.reason==="theme" ? "theme" : "generic"}" selected disabled>${esc(ordinaryUnavailable(effective))}</option>` : ""}`;
  }
  function ordinaryImpact(context) {
    return Object.hasOwn(context.assembly?.previewSelections || {},"whole") ? designText("design.sample.impact","Образец задачи действует на экраны без собственного выбора. Сборка изображений снимет этот выбор для всей задачи.") : "";
  }
  function ordinaryStatus(context) {
    const message=ordinaryResult && clearContextCurrent(ordinaryResult) && ordinaryResult.context.dialog===context.dialog ? ordinaryResult.message : "";
    const busy=ordinaryBusy();
    return `<div data-ud-ordinary-state aria-busy="${busy ? "true" : "false"}">${busy && ordinaryPending.clearing ? `<small>${designText("design.sample.returning","Возврат к сборке…")}</small>` : ""}${message ? `<small class="ui-design-error">${esc(message)}</small>` : ""}</div>`;
  }
  function partGroup(screenValue, partId, title, context) {
    // Retained geometry can still show ordinary references, but grants no base/apply right.
    const items = hasRealArea(context,screenValue.id,partId) ? materials(screenValue.id,partId,context) : contextMaterials(context).filter(item=>ordinaryMaterial(item) && materialArea(item,screenValue.id,partId) && (!item.themeId || item.themeId===context.theme)), key = `${screenValue.id}/${partId}`, isExpanded = expanded.get(key) ?? (mode === "detailed");
    const viewedId = viewed.get(key), index = Math.max(0, items.findIndex(item => item.id === viewedId));
    const legacy="screen-"+screenValue.id+"-"+partId, groupId=partId === "whole" ? "screen-"+screenValue.id : detail.canvas.layouts.find(item=>item.id===legacy)?.visualParentGroupId === "screen-"+screenValue.id ? legacy : `part-${screenValue.id.length}-${screenValue.id}-${partId}`;
    const links=context.screens.filter(item=>item.relatedTo?.some(link=>link.screenId===screenValue.id&&(link.partId||"whole")===partId));
    const message=areaMessage(context,areaState(context,screenValue.id,partId));
    return `<section class="ui-design-part-group" data-group-id="${esc(groupId)}"><h4>${title == null ? designText("design.canvas.whole","Общий вид и стиль") : esc(title)} <button data-ud-expand="${esc(key)}" title="Раскрыть или свернуть варианты">${isExpanded ? designText("design.canvas.collapse","Свернуть") : designText("design.canvas.allVariants","Все варианты")}</button></h4>${links.length ? `<div class="ui-design-related">${designText("design.canvas.related","Открывает: ")}${links.map(item=>`<button data-ud-goto="${esc(item.id)}">${esc(item.title||item.id)}</button>`).join("")}</div>` : ""}${message ? `<div class="ui-design-area-message">${message}</div>` : ""}${!items.length ? "" : isExpanded ? `<div class="ui-design-variant-grid">${items.slice(0, viewed.get("limit/" + key) || 8).map(item => card(item, [item], 0, false, context)).join("")}</div>${items.length > (viewed.get("limit/" + key) || 8) ? `<button data-ud-more="${esc(key)}">${designText("design.canvas.more","Показать остальные ({count})",{count:items.length})}</button>` : ""}` : card(items[index], items, index, true, context)}${partId==="whole" ? ordinaryRows(context,screenValue.id) : ""}${hasRealArea(context,screenValue.id,partId) ? sceneList(context,screenValue.id,partId) : ""}</section>`;
  }
  function renderCanvas() {
    if(active)document.getElementById("zoomLabel").textContent=Math.round(zoom*100)+"%";
    const preserved=capturePanel(roots.canvas);
    const context=readContext({origin:"current",view:"canvas"}), groups = displayScreens(context), shown = mode === "detailed" ? groups : groups.filter(item => item.id === screen()?.id);
    const rootGroups = detail?.canvas.layouts || [];
    roots.canvas.innerHTML = `<div class="ui-design-toolbar"><select data-ud-screen aria-label="Экран"><option value="">Входящие материалы</option>${groups.map(item => `<option value="${esc(item.id)}"${item.id === screenId ? " selected" : ""}>${esc(item.title || item.id)}</option>`).join("")}</select><button data-ud-mode="compact" class="${mode === "compact" ? "active" : ""}">${designText("design.canvas.compact","Компактно")}</button><button data-ud-mode="detailed" class="${mode === "detailed" ? "active" : ""}">${designText("design.canvas.detailed","Подробно")}</button><span class="spacer"></span><button class="ui-design-icon" data-ud-action="compare" title="Сравнить выбранные картинки" aria-label="Сравнить выбранные картинки"${comparisonItems().length >= 2 ? "" : " disabled"}>${glyph("compare")}</button>${icon("preview", "Предпросмотр текущей сборки", "document")}${icon("library", "Библиотека демонстраций", "history")}</div>
      <div class="ui-design-surface"><div class="ui-design-plane ${mode}" style="zoom:${zoom}">${!taskId ? `<p>${designText("design.canvas.createHint","Создайте задачу слева и обсудите с ассистентом, что хотите сделать.")}</p>` : !groups.length || !screenId ? `<section class="ui-design-screen-group" data-group-id="references"><h3>${designText("design.canvas.incoming","Входящие материалы")}</h3><div class="ui-design-variant-grid">${contextMaterials(context).filter(item => !item.screenId && ordinaryMaterial(item)).map(item => card(item, [item], 0, false, context)).join("")}</div><p>${designText("design.canvas.referencesHint","Ассистент поможет разобрать материалы и выделить экраны.")}</p></section>` : shown.map((value, i) => {const group = rootGroups.find(item => item.id === "screen-" + value.id), areas = screenAreas(value); return `<section class="ui-design-screen-group" data-group-id="${esc("screen-" + value.id)}" style="${mode === "detailed" ? `left:${Number(group?.x) || i * 1000}px;top:${Number(group?.y) || 30}px` : ""}"><header class="ui-design-group-heading" data-ud-group-drag="${esc("screen-" + value.id)}"><strong>${esc(value.title || value.id)}</strong><button data-ud-action="preview">${designText("design.canvas.preview","Предпросмотр")}</button></header><div class="ui-design-parts">${partGroup(value, areas.whole.id, value.parts?.find(part=>part.id==="whole")?.title || null, context)}${areas.parts.map(part => partGroup(value, part.id, part.title || part.id, context)).join("")}</div></section>`;}).join("")}</div></div>`;
    const plane=roots.canvas.querySelector(".ui-design-plane");
    if(plane){
      const diagnostics=sceneDiagnostics(context);if(diagnostics){const node=document.createElement("div");node.innerHTML=diagnostics;plane.append(node);}
      if(taskId && (!groups.length || !screenId)){
        const incoming=readScenes(context),node=document.createElement("div");node.className="ui-design-scene-lists";
        node.innerHTML=incoming.incoming.map(row=>sceneRow(context,row,null)).join("")+incoming.unavailable.map(()=>`<p class="ui-design-error">${designText("design.canvas.unavailable","Материал недоступен")}</p>`).join("");
        const references=roots.canvas.querySelector('[data-group-id="references"]'),samples=document.createElement("div");
        samples.innerHTML=ordinaryRows(context,null);references.append(samples,node);
      }
    }
    registerSceneControls(roots.canvas);registerOrdinaryControls(roots.canvas);restorePanel(roots.canvas,preserved);stampControls(roots.canvas);const captured=captureContext({origin:"current",view:"canvas"});stampImageTargets(roots.canvas,captured);loadImages(roots.canvas,captured);
    localizeDesign(roots.canvas);
  }
  function stampImageTargets(root, context) {
    for(const node of root.querySelectorAll("[data-ud-image]"))imageTargets.set(node,{context,id:node.dataset.udImage,role:node.dataset.udImageRole,screenId:node.dataset.udImageScreen,partId:node.dataset.udImagePart});
  }
  function validImageTarget(target) {
    const context=readContext(target.context.dialog || {origin:target.context.origin,savedId:target.context.savedId,view:target.context.view}),item=resolveDescriptor(context,"material",target.id);
    if(target.role==="base")return baseMaterial(context,item,target.screenId,target.partId) && selectedBase(context,target.screenId,target.partId)?.id===item.id;
    if(target.role==="card")return ordinaryMaterial(item);
    if(target.role==="compare")return comparableMaterial(item) && comparison().has(item.id);
    if(target.role==="eye")return readableMaterial(item);
    return false;
  }
  async function loadImages(root, context = captureContext(root===modal ? modalView : {origin:"current",view:"canvas"})) {
    for (const element of root.querySelectorAll("[data-ud-image]")) {
      const id=element.dataset.udImage, target=imageTargets.get(element);
      const live=()=>target && imageTargets.get(element)===target && target.id===id && isContextCurrent(context) && isContextCurrent(target.context) && element.isConnected && root.contains(element) && element.dataset.udImage===id;
      const fail=(key,message,args={},diagnostic)=>{if(!live())return;const node=document.createElement("div");node.className="ui-design-error";if(diagnostic)node.title=diagnostic;element.replaceChildren(node);setDesignMessage(node,key,message,args);};
      const unavailable=()=>fail("design.canvas.unavailable","Материал недоступен");
      if(!live())return;
      if(!validImageTarget(target)){unavailable();continue;}
      try {
        const content = await api.material({taskId:context.taskId, materialId:id});
        if (!live()) continue;
        if (!validImageTarget(target)) {unavailable();continue;}
        const node = document.createElement(content.kind === "image" ? "img" : "div");
        element.replaceChildren(node);
        if(content.kind==="image"){
          node.src=content.url;node.alt="Вариант интерфейса";node.dataset.designMaterialAlt="";
          const i18n=window.CanvasI18n;
          if(i18n?.getState().applied)i18n.bind(node,"design.canvas.materialAlt",{attribute:"alt"});
        }else{
          node.className="material-text";
          if(content.text)node.textContent=content.text;
          else setDesignMessage(node,"design.canvas.spreadsheetFallback","Табличный материал XLSX");
        }
      } catch (value) {
        if(!live())continue;
        if(!validImageTarget(target)||context.readonly)unavailable();
        else{
          const {diagnostic,detail}=designReadDiagnostic(value);
          fail("design.canvas.materialOpenFailed","Не удалось открыть материал: {detail}",{detail},diagnostic);
        }
      }
    }
  }
  function questionLabel(question) {
    if(!question.external)return roles[question.role];
    const id=question.external.role, table=window.ProjectUILabels?.roles;
    if(typeof id!=="string" || !id.trim())return "Штатное внедрение";
    const label=table && Object.prototype.hasOwnProperty.call(table,id) && typeof table[id]==="string" ? table[id] : id;
    return `Штатное внедрение · ${label}`;
  }
  function questionIdentity(question) {
    const external=question.external, implementation=state()?.implementation;
    return [question.id,Boolean(external),external?.runId,external?.questionId,external?.revision,
      external ? implementation?.runId : undefined,external ? implementation?.handoffId : undefined];
  }
  const sameQuestion = (a,b) => Boolean(a && b && a.length===b.length && a.every((value,index)=>Object.is(value,b[index])));
  function currentQuestion(identity) {
    const question=state()?.questions.find(item=>item.id===identity[0] && item.status==="open");
    if(!question || !sameQuestion(identity,questionIdentity(question)))return null;
    if(question.external && (state().hold || !state().implementation || state().implementation.status==="historical" || state().implementation.runId!==question.external.runId))return null;
    return question;
  }
  function liveAnswer(operation) {return isContextCurrent(operation.context) && answerPending.get(operation.key)===operation;}
  async function answerQuestion(button) {
    const captured=questionControls.get(button);
    if(!captured || !liveControl(button) || button.disabled || !roots.right.contains(button) || !isContextCurrent(captured.context) || !currentQuestion(captured.identity))return;
    const textarea=[...roots.right.querySelectorAll("[data-ud-answer]")].find(node=>node.dataset.udAnswer===captured.identity[0]);
    if(!textarea || !liveControl(textarea) || questionControls.get(textarea)!==captured || answerPending.has(captured.key))return;
    const text=textarea.value;
    panelDrafts.set(captured.key,text);
    if(!text.trim()){showError("Введите ответ на вопрос.");return;}
    const operation={...captured,loading:loading+1};
    answerPending.set(captured.key,operation);button.disabled=true;
    try {
      await command({type:"answer",questionId:captured.identity[0],text},captured.context,()=>liveAnswer(operation) && Boolean(currentQuestion(captured.identity)));
    } catch(value) {
      if(liveAnswer(operation) && loading===operation.loading && currentQuestion(captured.identity)){
        answerPending.delete(captured.key);
        showError(value);
      }
    } finally {
      // A replaced question/context may already own a new token. Never release it.
      if(liveAnswer(operation)){
        answerPending.delete(captured.key);
        for(const node of roots.right.querySelectorAll("[data-ud-answer-send]")){
          const current=questionControls.get(node);
          if(current?.key===captured.key && sameQuestion(current.identity,captured.identity))node.disabled=false;
        }
      }
    }
  }
  function partitionJobs(stateValue) {
    const jobs=stateValue?.jobs || [], questions=stateValue?.questions || [];
    const byId=new Map(), byEvent=new Map(), children=new Map(), byQuestion=new Map(), openJobs=new Set(), openQuestions=new Set();
    const index=(map,key,value)=>{if(typeof key==="string" && key)(map.get(key) || (map.set(key,[]),map.get(key))).push(value);};
    for(const job of jobs){index(byId,job.id,job);index(byEvent,job.eventId,job);index(children,job.parentJobId,job);}
    for(const q of questions){index(byQuestion,q.id,q);if(q.status==="open"){if(q.jobId)openJobs.add(q.jobId);if(q.id)openQuestions.add(q.id);}}
    const unique=(map,key)=>{
      const matches=map.get(key);if(matches?.length!==1)return null;
      const other=map===byId ? byEvent : map===byEvent ? byId : null;
      return other?.has(key) && (other.get(key).length!==1 || other.get(key)[0]!==matches[0]) ? null : matches[0];
    };
    // Artifact aliases accompany a result; they never prove an expectation closed.
    // Keep document categories separate from their versioned, registered paths.
    const artifacts=new Map(), artifactAliases=new Map();
    const record=value=>value && typeof value==="object" && !Array.isArray(value);
    const text=value=>typeof value==="string" && value.length>0;
    function artifact(identity,aliases,metadata,valid=true) {
      const key=JSON.stringify(identity), entry=artifacts.get(key) || {metadata:{},conflict:false};
      artifacts.set(key,entry);entry.conflict ||= !valid;
      for(const [name,value] of Object.entries(metadata)){
        if(value==null)continue;
        if(!text(value) || (entry.metadata[name]!=null && entry.metadata[name]!==value))entry.conflict=true;
        entry.metadata[name]=value;
      }
      for(const alias of aliases)if(text(alias)){
        if(!artifactAliases.has(alias))artifactAliases.set(alias,new Set());
        artifactAliases.get(alias).add(entry);
      }
      return entry;
    }
    const sameTask=value=>value.taskId==null || value.taskId===stateValue?.taskId;
    if(record(stateValue?.documents))for(const [id,value] of Object.entries(stateValue.documents)){
      artifact(["document",id],[id],{},typeof value==="string");
    }
    for(const owner of jobs)if(record(owner.documents))for(const [id,value] of Object.entries(owner.documents)){
      const valid=record(value) && text(value.relativePath) && sameTask(owner) && sameTask(value);
      const document=artifact(["document",id],[id],{},valid);
      if(record(value) && text(value.relativePath)){
        const path=artifact(["document-path",id,value.relativePath],[value.relativePath],{sha256:value.sha256},valid);
        (document.paths ||= new Map()).set(value.relativePath,path);
      }
    }
    for(const [kind,items] of [["material",stateValue?.materials],["preview",stateValue?.workingPreviews]]){
      for(const value of Array.isArray(items) ? items : [])if(record(value)){
        artifact([kind,value.id],[value.id,value.relativePath,value.resultId],{relativePath:value.relativePath,resultId:value.resultId,sha256:value.sha256},text(value.id) && text(value.relativePath) && sameTask(value));
      }
    }
    for(const [i,value] of (Array.isArray(stateValue?.demonstrations) ? stateValue.demonstrations : []).entries())if(record(value) && text(value.id)){
      // Each registration counts: even identical duplicate demo IDs are ambiguous.
      artifact(["demonstration",i],[value.id],{},sameTask(value));
    }
    // An ambiguous alias taints every linked artifact, including references
    // through its otherwise unique ID or resultId.
    for(const matches of artifactAliases.values())if(matches.size>1)for(const entry of matches)entry.conflict=true;
    const safePath=ref=>!/[\s\\%:?#\u0000-\u001f\u007f]/.test(ref) && ref.split("/").every(segment=>segment && segment!=="." && segment!=="..");
    const accompaniment=(ref,job)=>{
      // Missing native addresses must not fall back to an artifact alias.
      if(/^(job|result|answer|amendment)-/.test(ref))return false;
      // Inspect the original spelling before metadata; never normalize a path.
      if(/[\/\\:%\u0000-\u001f\u007f]/.test(ref) && !safePath(ref))return false;
      const matches=artifactAliases.get(ref);
      if(matches){
        if(matches.size!==1)return false;
        const entry=matches.values().next().value;
        return !entry.conflict && (!entry.paths || [...entry.paths].every(([path,value])=>!value.conflict && artifactAliases.get(path)?.size===1));
      }
      const previous=unique(byId,job.parentJobId);
      return ref.startsWith("results/") && safePath(ref) && Boolean(previous && completed(previous) && addressedReturn(job,previous));
    };
    const problems=job=>Boolean(job.error || job.errorCode || job.needsUser || job.result?.needsUser || (job.id && openJobs.has(job.id)) || (job.questionId && openQuestions.has(job.questionId)));
    const completed=job=>job?.status==="complete" && job.result?.outcome==="complete" && !problems(job);
    const resultEvent=job=>`result-${job.id}-${job.turnId || "receipt"}`;
    const addressedReturn=(receipt,job)=>receipt.source==="worker" && receipt.parentJobId===job.id && receipt.eventId===resultEvent(job) && unique(byId,job.id)===job && unique(byId,receipt.id)===receipt && unique(byEvent,receipt.eventId)===receipt;
    const returned=job=>completed(job) && (children.get(job.id) || []).some(receipt=>addressedReturn(receipt,job));
    function successor(next,job) {
      if(next.parentJobId!==job.id || next.role!==job.role || unique(byId,next.id)!==next || unique(byEvent,next.eventId)!==next)return false;
      if(next.source==="answer")return questions.some(q=>unique(byQuestion,q.id)===q && q.jobId===job.id && q.status==="answered" && next.eventId===`answer-${q.id}`);
      if(next.source==="amendment"){
        const matches=(Array.isArray(job.amendments) ? job.amendments : []).filter(a=>a.id && next.eventId===`amendment-${a.id}`);
        return matches.length===1;
      }
      return false;
    }
    function acyclic(job) {
      const visited=new Set();
      while(job){
        if(visited.has(job) || unique(byId,job.id)!==job || (job.eventId && unique(byEvent,job.eventId)!==job))return false;visited.add(job);
        if(job.parentJobId && !unique(byId,job.parentJobId))return false;
        job=job.parentJobId ? unique(byId,job.parentJobId) : null;
      }
      return true;
    }
    function historicalWait(job) {
      if(job.result?.outcome!=="wait" || !Array.isArray(job.result.resultRefs) || unique(byId,job.id)!==job || !acyclic(job))return false;
      const expected=[], continuations=[];
      for(const child of children.get(job.id) || []){
        if(successor(child,job)){continuations.push(child);continue;}
        // Runtime also returns a waiting worker's result. That incoming receipt
        // closes no new expectation of the waiting job itself.
        if(addressedReturn(child,job))continue;
        if(!["advisor","user"].includes(child.source) || !acyclic(child) || !returned(child))return false;
        expected.push(child);
      }
      if(!expected.length && !continuations.length)return false;
      let addressedRef=false;
      for(const ref of job.result.resultRefs){
        if(typeof ref!=="string" || !ref)return false;
        const idMatch=unique(byId,ref), eventMatch=unique(byEvent,ref);
        if((byId.has(ref) && !idMatch) || (byEvent.has(ref) && !eventMatch) || (idMatch && eventMatch && idMatch!==eventMatch))return false;
        if(!idMatch && eventMatch){
          const previous=unique(byId,eventMatch.parentJobId);
          if(!previous || !completed(previous) || !addressedReturn(eventMatch,previous))return false;
        }
        let linked=idMatch || eventMatch;
        if(!linked){if(accompaniment(ref,job))continue;return false;}
        // Resolve addressed result-return links back to this waiting's work.
        const visited=new Set();
        while(!expected.includes(linked) && !continuations.includes(linked)){
          if(visited.has(linked))return false;visited.add(linked);
          const previous=unique(byId,linked.parentJobId);
          if(!previous || !completed(previous) || !addressedReturn(linked,previous))return false;
          linked=previous;
        }
        addressedRef=true;
      }
      return !job.result.resultRefs.length || addressedRef;
    }
    const current=[], history=[];
    for(const job of jobs){
      const historical=!problems(job) && (job.status==="complete" || (job.status==="waiting" && historicalWait(job)));
      (historical ? history : current).push(job);
    }
    return {current,history};
  }
  function renderJob(job) {
    const label=Object.prototype.hasOwnProperty.call(roles,job.role) ? roles[job.role] : job.role;
    const diagnostics=[job.error,job.errorCode,job.errorDetail].filter(value=>value!=null && value!=="").map(value=>`<div class="ui-design-error ui-design-job-diagnostic">${esc(value)}</div>`).join("");
    const reason=["waiting","paused"].includes(job.status) || job.result?.outcome==="wait" || job.needsUser || job.result?.needsUser;
    return `<div class="ui-design-job"><small>${esc(label)} · ${esc(job.status)}</small><p class="ui-design-job-excerpt">${esc(job.text)}</p>${diagnostics}${reason && job.result?.summary ? `<div class="ui-design-job-diagnostic">${esc(job.result.summary)}</div>` : ""}<details data-ud-section="${esc(`p6-job:${job.id}`)}"><summary>${designText("design.canvas.details","Подробнее")}</summary><small>${esc(label)} · ${esc(job.status)} · ${esc(job.id)}</small><div class="ui-design-job-text">${esc(job.text)}</div></details></div>`;
  }
  function renderRight() {
    const preserved=captureLocalPanel(roots.right);
    for(const [key,operation] of answerPending)if(!isContextCurrent(operation.context) || !currentQuestion(operation.identity))answerPending.delete(key);
    const item = state()?.materials.find(item => item.id === selected), questions = state()?.questions.filter(item => item.status === "open") || [];
    const panelError=assignmentError?.identity===assignmentIdentity && assignmentIdentity?.materialId===selected && isContextCurrent(assignmentIdentity.context) ? assignmentError.message : error;
    const jobs=partitionJobs(state());
    const implementation=state()?.implementation, runLabels={RUNNING:"Выполняется",WAITING:"Ожидает",PAUSED:"На паузе",STOPPED:"Остановлено",NEEDS_ATTENTION:"Требует внимания",COMPLETED:"Завершено"};
    const implementationInfo=implementation?.runId?`<details open><summary>${designText("design.canvas.nativeRun","Штатное внедрение")}</summary><p>${esc(implementation.status==="stopped"?runLabels.STOPPED:runLabels[implementation.normalStatus]||implementation.status)}</p>${implementation.incidentKind?`<small>${esc(implementation.incidentKind)}</small>`:""}<button data-ud-action="open-implementation">${designText("design.canvas.openImplementation","Открыть внедрение")}</button></details>`:"";
    window.SidebarPanels.set(roots.right,`${implementationInfo}${panelError ? `<p class="ui-design-error" role="alert">${esc(panelError)}</p>` : ""}${state()?.importWarning ? `<p>${esc(state().importWarning)}</p>` : ""}<h3>${designText("design.canvas.info","Сведения")}</h3>${item ? `<p><strong>${esc(item.title)}</strong></p><p>${designText("design.materialCard.size","{extension} · {size} КБ",{extension:item.extension,size:Math.round(item.size / 1024)})}</p><p>${item.screenId ? esc(item.screenId) : designText("design.materialCard.inbox","Входящие")} / ${item.partId ? esc(item.partId) : designText("design.canvas.wholeShort","Общий вид")}</p><small>${item.sourceMaterialId ? designText("design.materialCard.derived","Доработка прежнего варианта") : designText("design.materialCard.original","Исходный материал")}</small><label>${designText("design.canvas.screen","Экран")}<select data-ud-assign-screen>${options(Object.fromEntries((state().screens || []).map(s => [s.id, s.title || s.id])), item.screenId)}</select></label><label>${designText("design.canvas.part","Часть")}<select data-ud-assign-part>${options({"": "Общий вид", ...Object.fromEntries((state().screens.find(s => s.id === item.screenId)?.parts || []).map(p => [p.id, p.title || p.id]))}, item.partId || "")}</select></label><button data-ud-action="assign">${designText("design.canvas.assign","Назначить область")}</button><label>${designText("design.canvas.comment","Комментарий")}<textarea data-ud-comment data-ud-comment-material="${esc(item.id)}">${esc(panelDrafts.has(panelDraftKey("comment", item.id)) ? panelDrafts.get(panelDraftKey("comment", item.id)) : item.comment)}</textarea></label><button data-ud-action="comment">${designText("design.canvas.saveComment","Сохранить комментарий")}</button>` : `<small>${designText("design.canvas.chooseMaterial","Выберите картинку или материал на полотне.")}</small>`}
      <details open data-ud-section="p6-questions"><summary>${designText("design.canvas.questions",`Вопросы (${questions.length})`,{count:questions.length})}</summary>${questions.map(q => `<div class="ui-design-job"><small>${esc(questionLabel(q))}</small><p>${esc(q.text)}</p><textarea data-ud-answer="${esc(q.id)}" aria-label="Ответ на вопрос">${esc(panelDrafts.has(panelDraftKey("answer", q.id)) ? panelDrafts.get(panelDraftKey("answer", q.id)) : "")}</textarea><button data-ud-answer-send="${esc(q.id)}"${answerPending.has(panelDraftKey("answer",q.id)) ? " disabled" : ""}>${designText("design.canvas.answer","Ответить")}</button></div>`).join("")}</details><details open data-ud-section="p6-jobs"><summary>${designText("design.canvas.jobs",`Поручения · ${jobs.current.length} текущих`,{count:jobs.current.length})}</summary>${jobs.current.map(renderJob).join("")}</details><details data-ud-section="p6-jobs-history"><summary>${designText("design.canvas.history",`История · ${jobs.history.length}`,{count:jobs.history.length})}</summary>${jobs.history.map(renderJob).join("")}</details><details open data-ud-section="p6-documents"><summary>${designText("design.canvas.documents","Документы")}</summary>${Object.entries(state()?.documents || {}).map(([name, text]) => `<details><summary>${esc(name)}</summary><div style="white-space:pre-wrap">${esc(text)}</div></details>`).join("")}</details>`,{kind:"ui-design",side:"right",ownerKey:JSON.stringify([binding(),taskId,selected,epoch])});
    const context=panelContext();
    registerAssignmentPanel(context,item?.id || null);
    for(const question of questions){
      const captured={context,identity:questionIdentity(question),key:panelDraftKey("answer",question.id,context)};
      for(const node of roots.right.querySelectorAll("[data-ud-answer],[data-ud-answer-send]"))if((node.dataset.udAnswer ?? node.dataset.udAnswerSend)===question.id)questionControls.set(node,captured);
    }
    restoreLocalPanel(roots.right,preserved);stampControls();
    localizeDesign(roots.right);
  }
  function mountSharedChat() {
    const form=roots.chat.querySelector('[data-ud-composer]');if(!form||!window.SharedChatView)return;
    const current=window.SharedChatView.get(form),toolbar=roots.chat.querySelector('.ui-design-toolbar');
    const roleNodes=toolbar?[...toolbar.querySelectorAll('[data-ud-role]')]:[...current.roles.children];
    const actionNodes=toolbar?[...toolbar.querySelectorAll('[data-ud-action]')]:[...current.actions.children,...roots.chat.querySelectorAll('.shared-chat-utilities [data-ud-action]')];
    const utilities=[],actions=actionNodes.filter(node=>!['preview','library'].includes(node.dataset.udAction));
    form.querySelector('[data-ud-voice]').disabled=!taskId;
    const select=document.createElement('select');select.dataset.udTask='';select.setAttribute('aria-label','Задача UI-дизайна');select.add(new Option('Новая задача','',false,!taskId));
    for(const task of overview?.tasks||[])select.add(new Option(task.title,task.taskId,false,task.taskId===taskId));
    const create=document.createElement('button');create.type='button';create.dataset.udAction='new';create.textContent='＋';create.title='Новая задача UI-дизайна';create.setAttribute('aria-label',create.title);
    window.SharedChatView.mount({root:roots.chat,shell:roots.chat,history:roots.chat.querySelector('.ui-design-chat-history'),form,input:form.elements.message,key:form.dataset.udComposer,kind:'ui-design',execution:executionView(),onExecution:executionCommand,roles:roleNodes,actions,utilities,attach:form.querySelector('[data-ud-action="import"]'),voice:form.querySelector('[data-ud-voice]'),cancel:form.querySelector('[data-ud-voice-cancel]'),retry:form.querySelector('[data-ud-voice-retry]'),voiceStatus:form.querySelector('[data-ud-voice-status]'),send:form.querySelector('[type="submit"]'),materials:form.querySelector('.ui-design-attachments'),footerLeft:[select,create,form.querySelector('label:has([name="amend"])')],onEnter:()=>form.requestSubmit(),onError:showError});
    toolbar?.remove();
  }
  function renderChat() {
    const key = `${bindingId()}/${taskId}/${role}`, existing = roots.chat.querySelector("[data-ud-composer]");
    if (existing?.dataset.udComposer === key) {
      const history=roots.chat.querySelector(".ui-design-chat-history");
      if(window.SharedChatView?.renderHistory)window.SharedChatView.renderHistory(history,historyMarkup());else history.innerHTML=historyMarkup();
      roots.chat.querySelector(".ui-design-attachments").innerHTML = attachmentsMarkup();
      mountSharedChat();
      localizeDesign(roots.chat);
      return;
    }
    void voice?.destroy(); voice = null;
    roots.chat.innerHTML = `<div class="ui-design-toolbar">${Object.entries(roles).map(([key, title]) => `<button data-ud-role="${key}" class="${key === role ? "active" : ""}">${title}</button>`).join("")}<span class="spacer"></span>${icon("preview", "Предпросмотр", "document")}${icon("library", "Демонстрации", "history")}<button data-ud-action="implement"${taskId ? "" : " disabled"} title="Передать принятый дизайн в штатное Внедрение">${designText("design.canvas.implement","Внедрить дизайн")}</button></div><div class="ui-design-chat-history">${historyMarkup()}</div><form class="ui-design-composer" data-ud-composer="${key}"><div class="ui-design-attachments">${attachmentsMarkup()}</div><textarea name="message" placeholder="Обсудите задачу или выбранный материал…" aria-label="Сообщение ${roles[role]}"${taskId ? "" : " disabled"}>${esc(draft().text)}</textarea><div class="ui-design-send-row">${icon("import", "Добавить материалы", "paperclip")}<button type="button" data-ud-voice class="ui-design-icon" title="Записать голосом"><img src="assets/advisor-ui/microphone.png" alt="Голос" width="18"></button><button type="button" data-ud-voice-cancel hidden>Отмена записи</button><button type="button" data-ud-voice-retry hidden>Повторить</button><span data-ud-voice-status></span><span style="flex:1"></span><label title="Текст будет дослан текущему поручению; документы остаются следующим сообщением"><input type="checkbox" name="amend" checked>${designText("design.canvas.amend","Уточнить текущую работу")}</label><button type="submit"${taskId ? "" : " disabled"}>Отправить</button></div></form>`;
    window.SharedChatView?.renderHistory?.(roots.chat.querySelector(".ui-design-chat-history"),historyMarkup());
    const composer = roots.chat.querySelector("form");
    if (taskId) voice = window.VoiceRecorder?.attach({button: composer.querySelector("[data-ud-voice]"), cancelButton: composer.querySelector("[data-ud-voice-cancel]"), retryButton: composer.querySelector("[data-ud-voice-retry]"), status: composer.querySelector("[data-ud-voice-status]"), input: composer.elements.message});
    mountSharedChat();
    localizeDesign(roots.chat);
  }
  function historyMarkup() {return (state()?.chats[role]?.messages || []).map(item => `<div class="ui-design-message ${esc(item.role)}"><small>${item.role === "user" ? designText("design.canvas.you","Вы") : designText("design.role."+role,roles[role])}</small>${esc(item.text)}</div>`).join("");}
  function attachmentsMarkup() {return draft().materialIds.map(value => `<button type="button" data-ud-detach="${esc(value)}">${esc(state()?.materials.find(item => item.id === value)?.title || value)} ×</button>`).join("");}
  function render() {if (!active || host.activeOwner!==owner) return; syncContext();renderLeft(); renderRight(); renderCanvas(); renderChat();stampControls();}
  async function saveDraft() {
    clearTimeout(draftTimer); if (!taskId) return;
    const input = roots.chat.querySelector("form")?.elements.message;
    if (!input) return;
    const text = input.value, materialIds = [...draft().materialIds];
    draft().text = text;
    await api.command({taskId, type: "draft", role, text, materialIds});
  }
  async function discuss(materialId, context=captureContext()) {
    const fresh=readContext(context.dialog || context);
    if(!isContextCurrent(context) || !readableMaterial(resolveDescriptor(fresh,"material",materialId)))return;
    const capturedRole=role,value=draft();
    const live=()=>isContextCurrent(context) && role===capturedRole && draft()===value;
    try {
      await saveDraft();if(!live())return;
      if (!value.materialIds.includes(materialId)) value.materialIds.push(materialId);
      await api.command({taskId:context.taskId, type: "draft", role:capturedRole, text: value.text, materialIds: [...value.materialIds]});
      if(live()){renderChat();stampControls();roots.chat.querySelector("textarea")?.focus();}
    } catch(value) {if(live())throw value;}
  }
  function readingOrigin(context, opener) {
    const returnView=context.dialog ? {...context.dialog} : {kind:"preview",screenId:screen()?.id || null,showLayout:false,comment:"",title:""};
    return {...returnView,origin:context.origin,readonly:context.readonly,savedId:context.savedId,source:"material",
      originContext:context,returnView,opener,snapshot:capturePanel(context.dialog ? modal : roots.canvas)};
  }
  function openModal(kind, materialId, origin = {origin:"current",readonly:false,savedId:null}) {
    const opener=origin.opener || (document.activeElement && (modal.contains(document.activeElement) || roots.canvas.contains(document.activeElement)) ? document.activeElement : null);
    capturePanel(modal);invalidateContext();stopWorkingFrame();
    modalView = {screenId:screen()?.id || null,demonstrationIndex:0,showLayout:false,comment:"",title:"",comparisonMode:"side",divider:50,opener,...origin,kind,materialId};
    if(kind==="library" && !origin.inspection)selectSavedVersion(0);
    if(!modal.open)modal.showModal();renderModal();
  }
  // Single local handoff to the common inspection renderer/lifecycle. It owns
  // the native view and return; this entry never selects or reads an HTML file.
  function openInspection({previewId,kind,source,context,opener}) {
    if(!liveControl(opener) || !isContextCurrent(context) || source!=="working-preview")return;
    const descriptor=resolveDescriptor(readContext(context.dialog || context),source,previewId);
    if(!descriptor.available || descriptor.kind!==kind)return;
    const origin=readingOrigin(context,opener);
    if(context.dialog?.kind==="eye" && context.dialog.returnView){
      origin.returnView={...context.dialog.returnView};origin.snapshot=context.dialog.snapshot;
    }else if(!context.dialog){
      origin.returnView.screenId=opener.closest("[data-ud-sample]")?.dataset.udSampleScreen || descriptor.screenId || null;
    }
    const inspection={previewId,kind,source,descriptor,originContext:context,returnView:origin.returnView,opener,snapshot:origin.snapshot};
    openModal("inspection",null,{...origin,...origin.returnView,origin:context.origin,readonly:context.readonly,savedId:context.savedId,source,inspection});
  }
  function inspectionItem(context, view) {
    const inspection=view.inspection;
    if(!inspection || inspection.source!=="working-preview")return null;
    const item=resolveDescriptor(context,inspection.source,inspection.previewId);
    return item.available && item.kind===inspection.kind ? item : null;
  }
  function inspectionMetadata(context, item) {
    if(!item)return `<p class="ui-design-error">${designText("design.canvas.unavailable","Материал недоступен")}</p>`;
    const area=context.screens.find(screen=>screen.id===item.screenId);
    const location=item.kind==="scene" ? sceneLocation(context,item) : `<small>${item.screenId
      ? designText("design.preview.area","Область: {area}",{area:area?.title || item.screenId})
      : designText("design.sample.taskArea","Область: Для задачи")}</small>${!item.screenId ? `<small>${designText("design.sample.taskFallback","Для экранов без собственного образца")}</small>` : ""}<small>${designThemeText("design.preview.themeNamed","Тема: {theme}",context,item)}</small>`;
    return `${context.readonly ? `<small>${designText("design.canvas.readOnlyDemo","Сохранённая демонстрация · только просмотр")}</small>` : ""}${location}${item.limitations!=null ? `<div class="ui-design-sample-limitations">${esc(item.limitations)}</div>` : ""}`;
  }
  function inspectionStatus(view) {
    const inspection=view.inspection;
    return `${inspection.returnPending ? `<small>${designText("design.preview.goingBack","Возвращение…")}</small>` : ""}${inspection.error ? `<p class="ui-design-error">${esc(inspection.error)}</p>` : ""}`;
  }
  async function returnInspection(element) {
    const context=controlContexts.get(element),view=modalView,inspection=view?.inspection;
    if(!liveControl(element) || context.dialog!==view || context.view!=="inspection" || !inspection || inspection.returnPending)return;
    const operation={context,token:++loading,focusMoved:false},focus=document.activeElement;
    const live=()=>inspection.returnPending===operation && isContextCurrent(context) && modalView===view;
    const focusChanged=event=>{if(live() && event.target!==focus && event.target!==document.body && event.target!==document.documentElement)operation.focusMoved=true;};
    const pointerChanged=event=>{if(live() && !element.contains(event.target))operation.focusMoved=true;};
    document.addEventListener("focusin",focusChanged,true);
    document.addEventListener("pointerdown",pointerChanged,true);
    inspection.returnPending=operation;inspection.error="";renderModal();
    try {
      if(!live())return;
      const next=await api.detail(context.taskId);
      if(!live() || loading!==operation.token || next?.state?.taskId!==context.taskId)return;
      // Disabling the focused return button can blur it to BODY. That is our
      // own blur; a later focus/pointer move by the user must still win.
      const currentFocus=document.activeElement,ownBlur=focus===element && element.disabled && (!currentFocus || currentFocus===document.body || currentFocus===document.documentElement);
      const restoreFocus=!operation.focusMoved && (currentFocus===focus || ownBlur);
      const movedFocus=!restoreFocus && modal.contains(currentFocus) ? capturePanel(modal).focused : null;
      // Accept only a fresh read owned by this inspection, before transitioning.
      detail=next;confirmedDetail++;
      invalidateContext();stopWorkingFrame();
      modalView={...inspection.returnView,origin:context.origin,readonly:context.readonly,savedId:context.savedId,retainScreen:true};
      render();renderModal();
      const restored=captureContext(modalView),snapshot=inspection.snapshot;
      if(snapshot && sameSurfaceContext(snapshot.context,restored))restorePanel(modal,restoreFocus ? snapshot : {...snapshot,focused:null});
      if(movedFocus){
        const replacement=[...modal.querySelectorAll("summary,button,input,select,textarea")].find(node=>panelControlIdentity(node)===movedFocus.identity && availablePanelControl(node,modal));
        if(replacement){replacement.focus({preventScroll:true});if(movedFocus.start!=null && replacement.setSelectionRange)try{replacement.setSelectionRange(movedFocus.start,movedFocus.end,movedFocus.direction);}catch{}replacement.scrollTop=movedFocus.top;replacement.scrollLeft=movedFocus.left;}
      }
      if(restoreFocus && !modal.contains(document.activeElement)){
        const candidate=[...modal.querySelectorAll("button,input,select,textarea")].find(node=>availablePanelControl(node,modal));
        candidate?.focus({preventScroll:true});
      }
    } catch(value) {
      if(live() && loading===operation.token){inspection.error="Не удалось вернуться: "+(value?.message || String(value));renderModal();}
    } finally {
      document.removeEventListener("focusin",focusChanged,true);
      document.removeEventListener("pointerdown",pointerChanged,true);
      if(inspection.returnPending===operation){inspection.returnPending=null;if(isContextCurrent(context) && modalView===view)renderModal();}
    }
  }
  function openScene(button) {
    const registered=sceneControls.get(button),context=controlContexts.get(button),row=button.closest("[data-ud-scene]");
    if(!registered || !liveControl(button) || !isContextCurrent(registered.context) || sceneSurfaces.get(registered.root)!==registered.renderToken ||
      !row || !registered.root.contains(button) || (registered.root===modal && context.dialog!==modalView) ||
      registered.id!==button.dataset.udSceneOpen || registered.id!==row.dataset.udScene || registered.source!==row.dataset.udSceneSource ||
      registered.area!==row.dataset.udSceneArea || registered.origin!==context.origin || registered.savedId!==context.savedId || registered.readonly!==context.readonly)return;
    const fresh=readContext(context.dialog || context),item=readScenes(fresh).items.find(item=>item.id===registered.id && item.source===registered.source);
    if(!item || (item.areaKey || "")!==registered.area){
      appendUnavailableMaterial(row);return;
    }
    if(item.source==="material")openModal("eye",item.id,readingOrigin(context,button));
    else openInspection({previewId:item.id,kind:item.kind,source:item.source,context,opener:button});
  }
  function sceneLocation(context,item) {
    const area=context.screens.find(screen=>screen.id===item.screenId);
    const real=hasRealArea(context,item.screenId,item.partId);
    const part=(area?.parts || []).find(part=>part.id===(item.partId || "whole"));
    const partTitle=part?.title || (item.partId && item.partId!=="whole" ? item.partId : "");
    const areaText=real
      ? designText("design.scene.area","Область: {screen} / {part}",{screen:area.title || area.id,part:partTitle || "Весь экран"},partTitle?null:{part:"design.scene.fullScreen"})
      : designText("design.scene.unassignedArea","Область: Назначьте сцену экрану/части");
    const themeText=item.themeId
      ? designThemeText("design.preview.themeNamed","Тема: {theme}",context,item)
      : designText("design.scene.sharedTheme","Тема: Общая");
    return `<small>${areaText} · ${themeText}</small>`;
  }
  const rect = (part, i, count) => {
    const value = part.rect; if (value && [value.x, value.y, value.width, value.height].every(n => Number.isFinite(n) && n >= 0 && n <= 1) && value.width > 0 && value.height > 0 && value.x + value.width <= 1 && value.y + value.height <= 1) return value;
    return {x: (i % 2) / 2, y: Math.floor(i / 2) / Math.ceil(count / 2), width: .5, height: 1 / Math.ceil(count / 2)};
  };
  function previewMarkup(context) {
    const {assembly,screens,readonly}=context;
    const selectedScreen = screens.find(item => item.id === modalView.screenId); if (!selectedScreen) return `${modalView.screenId ? `<p>${designText("design.canvas.screenUnavailable","Экран ещё недоступен")}</p>` : ""}<p>${designText("design.preview.partial","Схема и материалы появятся по мере подготовки. Полное заполнение не требуется.")}</p>`;
    const areas = screenAreas(selectedScreen), wholeState = areaState(context,selectedScreen.id,"whole");
    const whole = wholeState.base?.id || null;
    const controls = (partId, title, selectedId) => {
      const items = materials(selectedScreen.id, partId, context), index = items.findIndex(item => item.id === selectedId);
      const wholeLabel=title?esc(title):designText("design.canvas.whole","Общий вид и стиль");
      return readonly ? "" : `<div class="ui-design-preview-controls"><span>${wholeLabel}</span><button data-ud-preview-browse="-1" data-ud-part="${esc(partId)}" aria-label="Предыдущий вариант: ${esc(title || "Общий вид и стиль")}"${items.length ? "" : " disabled"}>${glyph("previous")}</button><small>${index >= 0 ? index + 1 : 0}/${items.length}</small><button data-ud-preview-browse="1" data-ud-part="${esc(partId)}" aria-label="Следующий вариант: ${esc(title || "Общий вид и стиль")}"${items.length ? "" : " disabled"}>${glyph("next")}</button></div>`;
    };
    const size=selectedScreen.size, aspect=size && Number.isFinite(size.width) && Number.isFinite(size.height) && size.width>0 && size.height>0 ? `${size.width}/${size.height}` : "16/9";
    const partsMarkup = areas.parts.map((part, i, parts) => {const bounds = rect(part, i, parts.length), value=areaState(context,selectedScreen.id,part.id), materialId=value.base?.id; return `<div class="ui-design-preview-part${!materialId && whole ? " over-whole" : ""}" style="left:${bounds.x * 100}%;top:${bounds.y * 100}%;width:${bounds.width * 100}%;height:${bounds.height * 100}%" data-ud-preview-part="${esc(part.id)}">${materialId ? `<div data-ud-image="${esc(materialId)}" data-ud-image-role="base" data-ud-image-screen="${esc(selectedScreen.id)}" data-ud-image-part="${esc(part.id)}" style="width:100%;height:100%"></div>` : !whole || modalView.showLayout || value.rawId ? `<div class="placeholder ui-design-area-message">${esc(part.title || part.id)}${areaMessage(context,value)}</div>` : ""}${controls(part.id, part.title || part.id, materialId)}</div>`;}).join("");
    const wholeControls = controls(areas.whole.id, areas.whole.title, whole);
    const wholeTitle = readonly ? `<div class="ui-design-preview-whole-title">${areas.whole.title ? esc(areas.whole.title) : designText("design.canvas.whole","Общий вид и стиль")}</div>` : "";
    return `${whole && wholeState.presence ? `<div class="ui-design-area-message"><small>${wholeState.presence}</small></div>` : ""}<div class="ui-design-preview-stage${whole ? "" : " empty-whole"}${modalView.showLayout ? " show-layout" : ""}" style="aspect-ratio:${whole ? aspect : "auto"}">${whole ? `<div class="ui-design-preview-whole" data-ud-image="${esc(whole)}" data-ud-image-role="base" data-ud-image-screen="${esc(selectedScreen.id)}" data-ud-image-part="whole"></div>${wholeTitle}${wholeControls}${partsMarkup}` : `<div class="ui-design-preview-whole-empty">${wholeTitle}${wholeControls}${areaMessage(context,wholeState)}</div><div class="ui-design-preview-parts-plane" style="aspect-ratio:${areas.parts.length ? aspect : "auto"}">${partsMarkup}</div>`}</div>`;
  }
  function selectSavedVersion(index) {
    invalidateContext();stopWorkingFrame();
    const saved=state()?.demonstrations?.[index];
    Object.assign(modalView,{origin:"saved",readonly:true,savedId:saved?.id ?? null,demonstrationIndex:index,retainScreen:false});
  }
  function renderModal() {modal.classList.toggle("ui-design-settings-models",modalView?.kind==="models");
    if(!modal.open || !modalView || !active || host.activeOwner!==owner)return;
    syncContext();
    const context=readContext(modalView), view=modalView, {saved,readonly,screens,assembly}=context;
    if(saved)view.demonstrationIndex=state().demonstrations.findIndex(item=>item.id===saved.id);
    const assemblyView=view.kind==="preview" || view.kind==="library";
    const previewScreenId=view.retainScreen ? view.screenId : screens.find(item=>item.id===view.screenId)?.id || screens[0]?.id || null;
    if(assemblyView && previewScreenId!==view.screenId){invalidateContext();view.screenId=previewScreenId;return renderModal();}
    const inspecting=view.kind==="inspection";
    const effective=effectiveOrdinary(context,previewScreenId), workingId=effective.id, working=inspecting ? inspectionItem(context,view) : assemblyView ? effective.descriptor : null;
    const sampleMarkup=()=>ordinaryOptions(context,previewScreenId);
    const desired=working && nativeIdentity(captureContext(view),working);
    const retained=working && nativeView && nativeLive(nativeView) && nativeView.identity===desired ? nativeView : null;
    const preserved=capturePanel(modal);
    let before="",after="";
    let content = "", title = "", footer = "";
    if(inspecting){
      title=working?designText(working.kind==='scene'?'design.preview.sceneCaption':'design.preview.workingCaption',working.kind==='scene'?'Сцена · {title}':'Работающий образец · {title}',{title:working.title||working.id}):designText('design.canvas.unavailable','Материал недоступен');
      before=`<div class="ui-design-inspection-meta" data-ud-inspection-meta>${inspectionMetadata(context,working)}</div>`;
      after=`<div data-ud-inspection-status>${inspectionStatus(view)}</div>`;
      content=working ? "" : before+after;
      footer=`<button data-ud-action="inspection-return">${context.origin==="saved"?designText("design.preview.returnDemo","Вернуться к демонстрации"):designText("design.preview.returnAssembly","Вернуться к сборке")}</button>${working ? '<button data-ud-action="inspection-retry" hidden>Открыть повторно</button>' : ""}<button data-ud-action="modal-close">Закрыть</button>`;
    } else if (view.kind === "compare") {
      const items = comparisonItems(context), sliding = view.comparisonMode === "slider" && items.length === 2;
      title = designText('design.preview.compareCount','Сравнение · {count} картинки',{count:items.length});
      const tile = item => `<article class="ui-design-comparison-tile"><strong>${esc(item.title)}</strong><div data-ud-image="${esc(item.id)}" data-ud-image-role="compare"></div><div class="ui-design-card-actions">${readonly ? "" : `<button data-ud-action="apply" data-ud-id="${esc(item.id)}"${applicableMaterial(context,item) ? "" : " disabled"}>${selectedBase(context,item.screenId,item.partId)?.id===item.id ? designText("design.materialCard.selected","Выбрано") : designText("design.canvas.usePreview","В предпросмотр")}</button>`}<button data-ud-action="discuss" data-ud-id="${esc(item.id)}">В текущий чат</button></div></article>`;
      content = sliding ? `<div class="ui-design-comparison-slider"><div data-ud-image="${esc(items[0].id)}" data-ud-image-role="compare"></div><div class="ui-design-comparison-overlay" data-ud-image="${esc(items[1].id)}" data-ud-image-role="compare" style="clip-path:inset(0 0 0 ${view.divider}%)"></div><div class="ui-design-comparison-divider" style="left:${view.divider}%"></div></div><label>${designText("design.preview.divider","Граница сравнения")}<input type="range" min="0" max="100" value="${view.divider}" data-ud-compare-divider aria-label="Граница сравнения"></label><div class="ui-design-comparison-grid">${items.map(tile).join("")}</div>` : `<div class="ui-design-comparison-grid">${items.map(tile).join("")}</div>`;
      footer = `<button data-ud-compare-mode="side" class="${sliding ? "" : "active"}">${designText("design.preview.side","Рядом")}</button><button data-ud-compare-mode="slider" class="${sliding ? "active" : ""}"${items.length === 2 ? "" : " disabled"}>${designText("design.preview.slider","Через разделитель · две картинки")}</button>`;
    } else if (view.kind === "eye") {
      const item=resolveDescriptor(context,"material",view.materialId),readable=readableMaterial(item);
      title = item.kind==="scene"?designText('design.preview.sceneCaption','Сцена · {title}',{title:item.title||item.id}):designText('design.preview.quick','Быстрый просмотр');
      content = readable ? `<div data-ud-material="${esc(item.id)}"><div data-ud-image="${esc(item.id)}" data-ud-image-role="eye"></div></div>${item.kind==="scene" ? sceneLocation(context,item) : ""}` : `<p class="ui-design-error">${designText("design.canvas.unavailable","Материал недоступен")}</p>`;
      footer = `<button data-ud-eye-browse="-1"${readable ? "" : " disabled"}>‹</button>${readonly || !applicableMaterial(context,item) ? "" : `<button data-ud-action="apply" data-ud-id="${esc(item.id)}">${designText("design.canvas.usePreview","В предпросмотр")}</button>`}${readable ? `<button data-ud-action="discuss" data-ud-id="${esc(item.id)}">В текущий чат</button>` : ""}<button data-ud-eye-browse="1"${readable ? "" : " disabled"}>›</button><button data-ud-action="modal-close">Закрыть</button>`;
    } else if (assemblyView) {
      title = readonly?(saved?designText('design.preview.saved','Демонстрация {index}/{total} · {title}',{index:view.demonstrationIndex+1,total:state().demonstrations.length,title:saved.title}):designText('design.preview.libraryEmpty','Демонстрация · библиотека пуста')):designText('design.preview.title','Предпросмотр сборки');
      after=working ? `<small data-ud-working-caption>${designText("design.preview.workingCaption","Работающий образец · {title}",{title:working.title})}${working.limitations ? ` · ${esc(working.limitations)}` : ""}</small>` : "";
      content = working ? "" : readonly && view.savedId && !context.available ? `<p class="ui-design-error">${designText("design.canvas.unavailable","Материал недоступен")}</p>` : `${workingId ? `<p class="ui-design-error">${designText(ordinaryUnavailableKey(effective),ordinaryUnavailable(effective))}${readonly && effective.reason==="missing" ? `<br>${designText("design.canvas.unavailable","Материал недоступен")}` : ""}</p>` : ""}${assembly ? previewMarkup(context) : `<p>${designText("design.preview.empty","Сохранённых сочетаний пока нет.")}</p>`}`;
      const external=`<small class="ui-design-sample-impact" data-ud-sample-impact>${ordinaryImpact(context)}</small><div data-ud-samples>${ordinaryRows(context,previewScreenId)}</div><div data-ud-ordinary-status>${ordinaryStatus(context)}</div><div class="ui-design-scene-lists">${sceneLists(context)}</div>`;
      if(working)after+=external;else content+=external;
      if (assembly) content += `<div class="ui-design-assembly-comment"><input data-ud-assembly-comment value="${esc(view.comment)}" placeholder="Комментарий к сборке…" aria-label="Комментарий к сборке"><button data-ud-action="discuss-assembly"><img src="assets/advisor-ui/advisor.png" alt="">${designText("design.preview.toChat","В чат")}</button></div>`;
      footer = readonly ? `<button data-ud-version="-1">${designText("design.preview.previous","‹ Версия")}</button><button data-ud-action="library-list">${designText("design.preview.allVersions","Все версии")}</button><button data-ud-version="1">${designText("design.preview.next","Версия ›")}</button>${saved ? `<button data-ud-action="base">Открыть как основу</button>` : ""}` : `<button data-ud-action="library">${designText("design.preview.versions","Версии демонстраций")}</button><span class="spacer"></span><input data-ud-demo-title value="${esc(view.title)}" placeholder="Название демонстрации"><button class="primary" data-ud-action="approve">${designText("design.preview.approve","Утвердить в библиотеку")}</button>`;
    } else if (view.kind === "library-list") {
      title = designText('design.preview.allDemos','Все демонстрации'); content = `<div class="ui-design-library-list">${(state()?.demonstrations || []).map((item, i) => `<button data-ud-library-index="${i}"><strong>${esc(item.title)}</strong><br>${item.screens?.length || 0} экранов · ${esc(item.assembly?.theme)}<br>${esc(item.createdAt)}</button>`).join("")}</div>`;
    } else {stopWorkingFrame();renderSettingsModal(view.kind); return;}
    const themes = context.themes, themeOptions = {base: "Основная", ...Object.fromEntries(themes.map(item => [item.id, item.title]))};
    modal.classList.toggle("assembly-view", assemblyView || inspecting);
    modal.classList.toggle("inspection-view", inspecting);
    const header=`<strong>${title}</strong>${screens.length && (assemblyView) ? `<label>${designText("design.canvas.screen","Экран")}<select data-ud-preview-screen aria-label="Экран демонстрации">${!hasRealArea(context,view.screenId) ? `<option value="" selected disabled${view.screenId ? " data-ud-unavailable" : ""}>${view.screenId ? "Экран ещё недоступен" : "Экран не выбран"}</option>` : ""}${options(Object.fromEntries(screens.map(item => [item.id, item.title || item.id])), view.screenId)}</select></label><label>${glyph("palette")}${designText("design.preview.theme","Тема")}${readonly ? (assembly?.theme === "base" ? designText("design.preview.baseTheme","Основная") : `<span>${esc(themeOptions[assembly?.theme] || assembly?.theme)}</span>`) : `<select data-ud-preview-theme aria-label="Тема сборки">${options(themeOptions, assembly?.theme || "base")}</select>`}</label><label class="ui-design-layout-toggle">${glyph("layout")}<input type="checkbox" data-ud-preview-layout${view.showLayout ? " checked" : ""}>${designText("design.preview.layout","Разметка")}</label>` : ""}<button data-ud-action="maximize" title="Развернуть">${glyph("expand")}</button><button data-ud-action="modal-close" aria-label="Закрыть">${glyph("close")}</button>`;
    const nativeContent=working ? `<div data-ud-native-before>${before}</div><div class="ui-design-working-frame" aria-label="${esc(working.title || working.id)}" data-ud-working-frame="${esc(working.id)}"></div><div class="ui-design-error" data-ud-native-error></div><div data-ud-native-after>${after}</div>` : "";
    if(working && !inspecting)footer+='<button data-ud-action="inspection-retry" hidden>Открыть повторно</button>';
    if(retained){
      // Patch siblings only: neither the live frame nor its ancestors are moved
      // or replaced. The same builders supply full render and refresh.
      if(retained.header!==header)modal.querySelector('header').innerHTML=header;
      if(retained.footer!==footer)modal.querySelector('footer').innerHTML=footer;
      modal.querySelector('[data-ud-native-before]').innerHTML=before;
      modal.querySelector('[data-ud-native-after]').innerHTML=after;
      retained.item=working;
    }else{
      stopWorkingFrame();
      modal.innerHTML=`<header>${header}</header><section${working ? ' class="ui-design-working-section"' : ""}>${nativeContent}${content}</section><footer>${footer}</footer>`;
    }
    if (assemblyView && assembly && (!retained || retained.header!==header)) {
      const label = document.createElement("label"); label.innerHTML=designText('design.preview.view','Вид');
      const select = document.createElement("select"); select.dataset.udWorkingPreview = "";
      select.innerHTML = sampleMarkup();
      select.value = workingId || "";
      select.disabled = readonly || ordinaryBusy() || !hasRealArea(context,previewScreenId); label.append(select); modal.querySelector("header").insertBefore(label, modal.querySelector('[data-ud-action="maximize"]'));
    }
    const selector=modal.querySelector('[data-ud-working-preview]');
    if(selector){selector.innerHTML=sampleMarkup();selector.value=workingId || "";selector.disabled=readonly || ordinaryBusy() || !hasRealArea(context,previewScreenId);}
    const back=modal.querySelector('[data-ud-action="inspection-return"]');if(back)back.disabled=Boolean(view.inspection?.returnPending);
    registerSceneControls(modal);registerOrdinaryControls(modal);restorePanel(modal,preserved);stampControls();
    if(working && (assemblyView || inspecting)){
      if(retained){renderNativeError(retained);retained.place();}else startWorkingFrame(working);
      nativeView.header=header;nativeView.footer=footer;
    }
    const captured=captureContext(modalView);stampImageTargets(modal,captured);loadImages(modal,captured);
    localizeDesign(modal);
  }
  function capturePanel(root) {
    const context=panelContexts.get(root);
    if(!context)return {};
    const sections=panelSections(root), key=surfaceContextKey(context), retained=surfaceSections.get(key)?.sections || new Map();
    for(const [id,open] of sections)retained.set(id,open);
    const node=root.contains(document.activeElement) ? document.activeElement : null;
    const scroller=panelScroller(root);
    const snapshot={context,sections:retained,top:root.scrollTop,left:root.scrollLeft,scroll:scroller?.scrollTop || 0,scrollLeft:scroller?.scrollLeft || 0,
      focused:node && {identity:panelControlIdentity(node),start:node.selectionStart,end:node.selectionEnd,direction:node.selectionDirection,top:node.scrollTop,left:node.scrollLeft}};
    surfaceSections.set(key,snapshot);return snapshot;
  }
  const panelScroller = root => root===roots.canvas ? root.querySelector(".ui-design-surface") : root.querySelector("section");
  const surfaceContextKey = context => JSON.stringify([context.binding,context.taskId,context.epoch,context.origin,context.view,context.readonly,context.savedId,context.screenId,context.theme,context.dialog?.inspection?.previewId]);
  const sameSurfaceContext = (a,b) => samePanelContext(a,b) && surfaceContextKey(a)===surfaceContextKey(b);
  function restorePanel(root,preserved) {
    const context=captureContext(root===modal ? modalView : {origin:"current",view:"canvas"});panelContexts.set(root,context);
    if(!isContextCurrent(context))return;
    const retained=surfaceSections.get(surfaceContextKey(context));if(retained)restorePanelSections(root,retained.sections);
    const same=sameSurfaceContext(preserved.context,context), snapshot=same ? preserved : retained;
    const scroller=panelScroller(root);
    if(snapshot){if(scroller){scroller.scrollTop=snapshot.scroll;scroller.scrollLeft=snapshot.scrollLeft;}root.scrollTop=snapshot.top;root.scrollLeft=snapshot.left;}
    else {if(scroller){scroller.scrollTop=0;scroller.scrollLeft=0;}root.scrollTop=0;root.scrollLeft=0;}
    if(!same)return;
    const saved=preserved.focused,node=saved && [...root.querySelectorAll("summary,input,select,textarea,button")].find(node=>panelControlIdentity(node)===saved.identity);
    if(node && availablePanelControl(node,root)){
      // Preserve focus inside an unchanged native frame/ordinary input.
      if(document.activeElement!==node)node.focus({preventScroll:true});
      if(saved.start!=null && node.setSelectionRange)try{node.setSelectionRange(saved.start,saved.end,saved.direction);}catch{}
      node.scrollTop=saved.top;node.scrollLeft=saved.left;
    }
    if(scroller){scroller.scrollTop=preserved.scroll;scroller.scrollLeft=preserved.scrollLeft;}
    root.scrollTop=preserved.top;root.scrollLeft=preserved.left;
  }
  function showDesignSettingsFailure(node,failure){
    if(!node)return;
    const diagnostic=String(failure?.message||failure);
    const detail=diagnostic.replace(/^Error invoking remote method '[^']+': (?:\w+Error: |Error: )?/u,'');
    const tagged=/^\[Canvas Design Settings:(UI_DESIGN_SETTINGS_REVISION_INVALID|UI_DESIGN_SETTINGS_REVISION_MISMATCH)\] ([\s\S]+)$/u.exec(detail);
    const key=tagged
      ?'design.settings.'+(tagged[1]==='UI_DESIGN_SETTINGS_REVISION_INVALID'?'revisionInvalid':'revisionMismatch')
      :'workflow.settings.notice.failedDetail';
    node.hidden=false;
    window.ProjectUILabels.settingsNotice(node,tagged?.[2]||detail,key,{diagnostic,args:{detail:tagged?.[2]||detail}});
  }
  function renderSettingsModal(kind) {
    const preserved=capturePanel(modal);
    const settings = state()?.settings || newSettings, disabled = Boolean(taskId), catalog = detail?.modelCatalog || overview?.modelCatalog || {};
    let content = "", title = "";
    const choiceGroup = (label, key, values, current, disable = disabled) => `<details name="ui-design-preferences" data-ud-section="${key}"><summary>${label} <small>· ${esc(values[current] || "Не задано")}</small></summary><div class="ui-design-options">${Object.entries(values).map(([value, text]) => `<button data-ud-setting="${key}" data-ud-value="${value}" class="${value === current ? "active" : ""}"${disable ? " disabled" : ""}>${text}</button>`).join("")}</div></details>`;
    if (kind === "preferences") {
      title = "Быстрые предпочтения";
      content = `${taskId ? "<p>Начальные предпочтения сохранены. Изменения можно согласовать в чате.</p>" : ""}${choiceGroup("Плотность", "density", {compact: "Компактно", moderate: "Умеренно", spacious: "Свободно"}, settings.preferences.density)}${choiceGroup("Использование ширины", "width", {full: "Использовать ширину", centered: "Содержимое по центру"}, settings.preferences.width)}${choiceGroup("Палитра", "palette", {existing: "Стиль программы", blue: "Синяя", dark: "Тёмная", light: "Светлая"}, settings.preferences.palette)}${choiceGroup("Поверхности", "surface", {existing: "Как в программе", flat: "Плоские", glass: "Стекло", layered: "Объёмные"}, settings.preferences.surface)}${choiceGroup("Размер кнопок и полей", "controlSize", {compact: "Маленькие", regular: "Средние", large: "Крупные"}, settings.preferences.controlSize)}${choiceGroup("Форма кнопок и полей", "controlShape", {existing: "Как в программе", rectangular: "Прямоугольные", pill: "Капсулы"}, settings.preferences.controlShape)}${choiceGroup("Скругление", "rounding", {existing: "Как в программе", none: "Без скругления", subtle: "Небольшое", round: "Выраженное"}, settings.preferences.rounding)}${choiceGroup("Размер текста", "textSize", {compact: "Компактный", regular: "Обычный", large: "Крупный"}, settings.preferences.textSize)}${choiceGroup("Расстояние между строками", "lineSpacing", {compact: "Плотно", regular: "Обычно", spacious: "Свободно"}, settings.preferences.lineSpacing)}${choiceGroup("Декоративные эффекты", "effects", {none: "Без декоративных", restrained: "Сдержанные", expressive: "Выразительные", spectacular: "Впечатляющие"}, settings.preferences.effects)}<small>Впечатляющие — выразительный визуальный образ, а не увеличение перемещения кнопок.</small>${choiceGroup("Анимация", "animation", {none: "Без анимации", restrained: "Сдержанная", expressive: "Выразительная"}, settings.preferences.animation)}<details name="ui-design-preferences" data-ud-section="variation"><summary>Свобода вариантов</summary>${Object.entries({position: "Расположение элементов", size: "Размеры", surface: "Поверхности", effects: "Эффекты"}).map(([key, text]) => `<label>${text}<select data-ud-variation="${key}"${disabled ? " disabled" : ""}>${options({preserve: "Сохранить решение", common: "Общее решение", free: "Разные варианты"}, settings.variation[key])}</select></label>`).join("")}</details><small>Значки: PNG. Точные размеры и отдельные цветовые образцы можно обсудить или приложить как материалы.</small>`;
    } else if (kind === "models") {
      title = "Модели работников";
      content = Object.entries(roles).map(([key, name]) => {const profile = settings.profiles[key] || {}, modelId = profile.modelId || catalog.selectedModelId, model = catalog.models?.find(item => item.id === modelId); const efforts = (model?.supportedReasoningEfforts || []).map(item => item.reasoningEffort || item); return `<div class="ui-design-model-row"><span>${name}</span><select aria-label="Модель · ${esc(name)}" data-ud-model="${key}" data-ud-settings-revision="${esc(detail?.settingsRevision||'')}"><option value="">Модель приложения</option>${options(Object.fromEntries((catalog.models || []).map(item => [item.id, item.displayName || item.id])), profile.modelId || "")}</select><select aria-label="Усилие · ${esc(name)}" data-ud-effort="${key}" data-ud-settings-revision="${esc(detail?.settingsRevision||'')}"><option value="">Авто</option>${options(Object.fromEntries(efforts.map(item => [item, item])), profile.reasoningEffort || "")}</select></div>`;}).join("");
    } else if (kind === "review-settings") {
      const review=modalView.reviewDraft ??= structuredClone(settings.review);
      title = "Проверка: что сравнивать";
      const checks = Object.entries(reviewCriteria).map(([value, title]) => `<label><input type="checkbox" name="review-criteria" value="${esc(value)}"${review.criteria?.includes(value) ? " checked" : ""}><span>${esc(title)}</span></label>`).join("");
      content = `<div class="ui-design-review-settings"><fieldset><legend>Критерии проверки</legend><div class="ui-design-review-criteria">${checks}</div></fieldset><label class="ui-design-review-field"><span>Строгость</span><select data-ud-review-strictness>${options({style: "Передать общий характер", close: "Близкое соответствие", exact: "Максимально точное соответствие"}, review.strictness)}</select></label><label class="ui-design-review-field"><span>Комментарий</span><textarea data-ud-review-comment rows="4">${esc(review.comment)}</textarea></label><small class="ui-design-review-hint">Передаётся то, что вы заполнили; обязательной анкеты нет.</small><div class="ui-design-review-actions"><button data-ud-action="save-review">Сохранить</button></div></div>`;
    }
    modal.innerHTML = `<header><strong>${title}</strong><button data-ud-action="modal-close" aria-label="Закрыть">×</button></header><section>${content}${kind==='models'?'<div class="ui-design-settings-error" data-ud-settings-error role="alert" hidden></div>':''}</section>`;
    restorePanel(modal,preserved);stampControls();
    localizeDesign(modal);
  }
  async function act(action, element, providedContext=null, providedMaterialId=null) {
    if(providedContext){if(!['preview','library','compare','eye'].includes(action)||!isContextCurrent(providedContext))return;}
    else if(!liveControl(element))return;
    const context=providedContext||controlContexts.get(element);
    if(action==="assign"){await assignMaterial(element);return;}
    if(action==="inspection-return"){await returnInspection(element);return;}
    if(action==="inspection-retry"){
      if(context.dialog===modalView && !modalView.inspection?.returnPending && nativeView?.error && nativeLive(nativeView)){
        nativeView.closeRequested=false;
        stopWorkingFrame();renderModal();
      }
      return;
    }
    if(context.view==="inspection" && !["modal-close","maximize"].includes(action))return;
    const explicitId=providedMaterialId||element.dataset.udId || element.closest("[data-ud-material]")?.dataset.udMaterial;
    const materialId = action==="apply" ? explicitId : explicitId || selected;
    if(action==="apply") {
      const fresh=readContext(context.dialog || {origin:"current",view:"canvas"});
      if(!isWritableContext(context) || !applicableMaterial(fresh,resolveDescriptor(fresh,"material",materialId)))return;
    }
    if (materialId) {selected = materialId; renderRight();}
    if (action === "create") {
      newSettings.origin = roots.left.querySelector("[data-ud-origin]").value;
      newSettings.criteria = [...roots.left.querySelectorAll('input[name="criteria"]:checked')].map(item => item.value);
      newSettings.generation = roots.left.querySelector("[data-ud-generation]").checked;
      newTitle=roots.left.querySelector("[data-ud-title]").value;
      const created = await api.create({title:newTitle || "Новый дизайн",settings:structuredClone(newSettings)});if(isContextCurrent(context))await refresh(created.taskId);
    } else if (action === "new") {invalidateContext();const transition=captureContext();await saveDraft();if(!isContextCurrent(transition))return;closeModal();taskId = null; detail = null; newSettings = structuredClone(overview.defaults);newTitle="";render(); persist();}
    else if (action === "import") {if (taskId) {await api.import({taskId}); await refresh();}}
    else if (action === "export-task") {if (taskId) await api.exportTask(taskId);}
    else if (action === "import-task") {await saveDraft(); const task = await api.importTask(); if (!task.canceled) await refresh(task.taskId);}
    else if (["preferences", "models", "review-settings", "preview", "library"].includes(action)) {if (action === "models") {await window.desktopAPI.codex.loadModels();if(!isContextCurrent(context))return;await refresh();if(!isContextCurrent(context))return;} if (taskId || ["preferences", "models", "review-settings"].includes(action)) openModal(action);}
    else if (action === "open-implementation") {const task=state()?.implementation?.taskId;if(task)await window.openProjectWorkflowWorkspace({taskId:task});}
    else if (action === "compare") {if (comparisonItems(context).length >= 2) openModal("compare",null,readingOrigin(context,element));}
    else if (action === "eye") openModal("eye",materialId,readingOrigin(context,element));
    else if (action === "apply") await command({type: "select", materialId},context);
    else if (action === "discuss") await discuss(materialId,context);
    else if (action === "discuss-assembly") {
      const {saved,assembly,themes}=context;if(!assembly)return;
      const note=modalView.comment.trim(), isSaved=context.origin==="saved";
      await saveDraft();if(!isContextCurrent(context))return;const value=draft();
      value.materialIds=[...new Set([...value.materialIds,...Object.values(assembly.selections || {})])];
      value.text+=`${value.text ? "\n\n" : ""}Обсудим ${isSaved ? `демонстрацию «${saved.title}»` : "текущую сборку"}. Тема: ${themes.find(t=>t.id===assembly.theme)?.title || "Основная"}.\nВыбор частей: ${JSON.stringify(assembly.selections)}\nРаботающие образцы: ${JSON.stringify(assembly.previewSelections||{})}${note ? `\nКомментарий: ${note}` : ""}`;
      const input=roots.chat.querySelector("textarea");if(input)input.value=value.text;
      await api.command({taskId:context.taskId,type:"draft",role,text:value.text,materialIds:value.materialIds});
      if(!isContextCurrent(context))return;closeModal();renderChat();roots.chat.querySelector("textarea")?.focus();
    }
    else if (action === "approve") {if(isWritableContext(context))await command({type:"approve",title:modalView.title || "Демонстрация"},context);}
    else if (action === "base") {if(!assemblyContext(context) || !context.saved)return;const next=await command({type:"base",demonstrationId:context.savedId},context);if(!next || !isContextCurrent(context))return;invalidateContext();stopWorkingFrame();Object.assign(modalView,{kind:"preview",origin:"current",readonly:false,savedId:null});renderModal();}
    else if (action === "library-list") {invalidateContext();stopWorkingFrame();modalView.kind="library-list";renderModal();}
    else if (action === "modal-close") closeModal();
    else if (action === "maximize") {modal.style.width = modal.style.width === "98vw" ? "" : "98vw";nativeView?.place();}
    else if (action === "comment") await command({type: "comment", materialId: selected, text: roots.right.querySelector("[data-ud-comment]").value});
    else if (action === "save-review") {
      const review = {criteria: [...modal.querySelectorAll('[name="review-criteria"]:checked')].map(item => item.value), strictness: modal.querySelector("[data-ud-review-strictness]").value, comment: modal.querySelector("[data-ud-review-comment]").value};
      if(taskId){const next=await command({type:"settings",settings:{review}},context);if(!next)return;}else newSettings.review=review;if(isContextCurrent(context))closeModal();
    } else if (action === "implement") await command({type: "implement"});
  }
  async function click(event) {
    if (!active || host.activeOwner!==owner || !event.target.isConnected || !event.target.closest(".ui-design-root,.ui-design-modal")) return;
    const element = event.target.closest("button");
    if(element && !liveControl(element))return;
    if(element?.hasAttribute("data-ud-scene-open")){if(!element.disabled)openScene(element);return;}
    if(element?.hasAttribute("data-ud-sample-open")){openOrdinary(element);return;}
    if(element?.hasAttribute("data-ud-sample-apply")){await applyOrdinary(element,element.dataset.udSampleApply);return;}
    const material = event.target.closest("[data-ud-material]"); if (material) {selected = material.dataset.udMaterial; renderRight();}
    if (!element || !liveControl(element) || element.disabled) return;
    if (element.dataset.udAction) {event.preventDefault(); await act(element.dataset.udAction, element);}
    else if (element.dataset.udCompareMode) {const context=controlContexts.get(element);if(context.dialog!==modalView || context.view!=="compare" || !["side","slider"].includes(element.dataset.udCompareMode) || (element.dataset.udCompareMode==="slider" && comparisonItems(context).length!==2))return;modalView.comparisonMode = element.dataset.udCompareMode; renderModal();}
    else if (element.dataset.udRole) {const context=captureContext();await saveDraft();if(!isContextCurrent(context))return;role = element.dataset.udRole; renderChat();stampControls();persist();}
    else if (element.dataset.udOwner) {if (taskId) await command({type: "choice-owner", value: element.dataset.udOwner}); else {newSettings.choiceOwner = element.dataset.udOwner; renderLeft();}}
    else if (element.dataset.udMode) {mode = element.dataset.udMode; renderCanvas(); persist();}
    else if (element.dataset.udGoto) {if(!(roots.left.contains(element) || roots.canvas.contains(element)) || !displayScreens().some(item=>item.id===element.dataset.udGoto))return;invalidateContext();screenId=element.dataset.udGoto;selected=null;renderCanvas();renderRight();renderLeft();persist();}
    else if (element.dataset.udExpand) {const key = element.dataset.udExpand; expanded.set(key, !(expanded.get(key) ?? (mode === "detailed"))); renderCanvas();}
    else if (element.dataset.udMore) {viewed.set("limit/" + element.dataset.udMore, 100000); renderCanvas();}
    else if (element.dataset.udBrowse) {const context=readContext({origin:"current",view:"canvas"}),current=resolveDescriptor(context,"material",element.dataset.udCurrent);if(!baseMaterial(context,current,current.screenId,current.partId))return;const items=materials(current.screenId,current.partId || "whole",context),index=items.findIndex(item=>item.id===current.id);if(!items.length)return;viewed.set(`${current.screenId}/${current.partId || "whole"}`,items[(index+Number(element.dataset.udBrowse)+items.length)%items.length].id);renderCanvas();}
    else if (element.dataset.udEyeBrowse) {
      if(!modal.open || modalView?.kind!=="eye" || !modal.contains(element))return;
      const context=readContext(modalView),current=resolveDescriptor(context,"material",modalView.materialId);
      if(!readableMaterial(current)){renderModal();return;}const items=contextMaterials(context).filter(item=>readableMaterial(item) && materialArea(item,current.screenId,current.partId)),index=items.findIndex(item=>item.id===current.id);
      if(index<0 || !items.length){renderModal();return;}invalidateContext();modalView.materialId=items[(index+Number(element.dataset.udEyeBrowse)+items.length)%items.length].id;renderModal();
    }
    else if (element.dataset.udPreviewBrowse) {
      const context=controlContexts.get(element);if(!assemblyContext(context) || !isWritableContext(context,context.screenId,element.dataset.udPart))return;
      const items=materials(modalView.screenId,element.dataset.udPart,context),current=context.assembly?.selections?.[`${modalView.screenId}/${element.dataset.udPart}`],index=items.findIndex(item=>item.id===current);
      if(items.length)await command({type:"select",materialId:items[(index+Number(element.dataset.udPreviewBrowse)+items.length)%items.length].id},context);
    }
    else if (element.dataset.udVersion) {const count=state()?.demonstrations?.length || 0;if(count){selectSavedVersion((modalView.demonstrationIndex+Number(element.dataset.udVersion)+count)%count);renderModal();}}
    else if (element.dataset.udLibraryIndex) {invalidateContext();modalView.kind="library";selectSavedVersion(Number(element.dataset.udLibraryIndex));renderModal();}
    else if (element.hasAttribute("data-ud-pause")) await command({type: state().hold ? "resume" : "pause"});
    else if (element.dataset.udDetach) {draft().materialIds = draft().materialIds.filter(id => id !== element.dataset.udDetach); await saveDraft(); renderChat();}
    else if (element.hasAttribute("data-ud-answer-send")) await answerQuestion(element);
    else if (element.dataset.udSetting) {if(taskId)return;newSettings.preferences[element.dataset.udSetting] = element.dataset.udValue; renderSettingsModal("preferences");}
  }
  document.addEventListener("click",event=>{const context=captureContext();void click(event).catch(value=>{if(isContextCurrent(context))showError(value);});});
  function saveInitialField(element) {
    if(taskId || !newSettings || !liveControl(element) || !roots.left.contains(element))return;
    if(element.matches("[data-ud-title]"))newTitle=element.value;
    if(element.matches("[data-ud-origin]"))newSettings.origin=element.value;
    if(element.matches("[data-ud-generation]"))newSettings.generation=element.checked;
    if(element.matches('input[name="criteria"]'))newSettings.criteria=[...roots.left.querySelectorAll('input[name="criteria"]:checked')].map(item=>item.value);
  }
  function saveReviewDraft(element) {
    if(modalView?.kind!=="review-settings" || !modalView.reviewDraft || !modal.contains(element) || !liveControl(element))return;
    if(element.matches("[data-ud-review-comment]"))modalView.reviewDraft.comment=element.value;
    if(element.matches("[data-ud-review-strictness]"))modalView.reviewDraft.strictness=element.value;
    if(element.matches('input[name="review-criteria"]'))modalView.reviewDraft.criteria=[...modal.querySelectorAll('input[name="review-criteria"]:checked')].map(item=>item.value);
  }
  roots.left.addEventListener("input",event=>saveInitialField(event.target));
  roots.right.addEventListener("input", event => {
    if (!active || !liveControl(event.target) || !roots.right.contains(event.target) || !samePanelContext(panelContexts.get(roots.right),panelContext())) return;
    const input = event.target;
    if (input.matches("[data-ud-comment-material]")) panelDrafts.set(panelDraftKey("comment", input.dataset.udCommentMaterial,panelContexts.get(roots.right)), input.value);
    if (input.matches("[data-ud-answer]")) {
      const captured=questionControls.get(input);
      if(captured && isContextCurrent(captured.context) && currentQuestion(captured.identity))panelDrafts.set(captured.key,input.value);
    }
  });
  roots.chat.addEventListener("submit", event => {
    if (!active || !event.target.matches("[data-ud-composer]") || !liveControl(event.target.elements.message)) return; event.preventDefault();
    const form = event.target, text = form.elements.message.value; if (!text.trim()) return;
    clearTimeout(draftTimer);
    const sentContext=captureContext(),sentRole = role, sentTask = taskId, sentDraftKey=`${bindingId()}/${taskId}/${role}`, value = structuredClone(draft()); value.text = text;
    localDrafts.set(sentDraftKey, {text: "", materialIds: []}); form.elements.message.value = "";
    void command({type: "send", role: sentRole, text, materialIds: value.materialIds, amend: form.elements.amend.checked}).catch(error => {
      const current = localDrafts.get(sentDraftKey);
      if (current && !current.text && !current.materialIds.length) {localDrafts.set(sentDraftKey, value); if (taskId === sentTask && role === sentRole && form.isConnected) form.elements.message.value = text;}
      if(isContextCurrent(sentContext))showError(error);
    });
  });
  roots.chat.addEventListener("input",event=>{if(active && liveControl(event.target) && event.target.name==="message"){draft().text=event.target.value;const context=captureContext();clearTimeout(draftTimer);draftTimer=setTimeout(()=>{if(isContextCurrent(context))void saveDraft().catch(value=>{if(isContextCurrent(context))showError(value);});},300);}});
  modal.addEventListener("input", event => {
    if (!modalView || !liveControl(event.target)) return;
    saveReviewDraft(event.target);
    if (event.target.matches("[data-ud-assembly-comment]")) modalView.comment = event.target.value;
    if (event.target.matches("[data-ud-demo-title]")) modalView.title = event.target.value;
    if (event.target.matches("[data-ud-compare-divider]")) {
      const context=controlContexts.get(event.target),overlay=modal.querySelector(".ui-design-comparison-overlay"),divider=modal.querySelector(".ui-design-comparison-divider"),value=Number(event.target.value);
      if(context.dialog!==modalView || context.view!=="compare" || modalView.comparisonMode!=="slider" || comparisonItems(context).length!==2 || !overlay?.isConnected || !divider?.isConnected || !Number.isFinite(value))return;
      modalView.divider = Math.max(0,Math.min(100,value));
      overlay.style.clipPath = `inset(0 0 0 ${modalView.divider}%)`;
      divider.style.left = `${modalView.divider}%`;
    }
  });
  document.addEventListener("change", event => {
    if(event.target.matches("[data-ud-scene-select]")){void changeScene(event.target);return;}
    if(event.target.matches("[data-ud-working-preview]")){if(!event.target.value)void clearOrdinary(event.target);else void applyOrdinary(event.target,event.target.value);return;}
    if (!active || !event.target.closest(".ui-design-root,.ui-design-modal") || !liveControl(event.target) || event.target.disabled) return;
    const element = event.target;
    const context=controlContexts.get(element);
    const report=value=>{if(isContextCurrent(context))showError(value);};
    saveInitialField(element);
    saveReviewDraft(element);
    if (element.matches("[data-ud-compare-select]")) {const fresh=readContext(context.dialog || {origin:"current",view:"canvas"});if(!isWritableContext(context) || !comparableMaterial(resolveDescriptor(fresh,"material",element.dataset.udCompareSelect)))return;if (element.checked) comparison().add(element.dataset.udCompareSelect); else comparison().delete(element.dataset.udCompareSelect); renderCanvas();}
    if(element.matches("[data-ud-task]")){invalidateContext();closeModal();newTitle="";newSettings=structuredClone(overview.defaults);const transition=captureContext(),nextTask=element.value || null;void saveDraft().then(()=>{if(isContextCurrent(transition))return refresh(nextTask);}).catch(value=>{if(isContextCurrent(transition))showError(value);});}
    if (element.matches("[data-ud-screen]")) changeCanvasScreen(element.value || null);
    if (element.matches("[data-ud-preview-screen]")) {if(!assemblyContext(context))return;invalidateContext();modalView.screenId = element.value; renderModal();}
    if (element.matches("[data-ud-preview-layout]")) {if(!assemblyContext(context))return;modalView.showLayout = element.checked; renderModal();}
    if(element.matches("[data-ud-preview-theme]")){const fresh=readContext(context.dialog || {origin:"current",view:"canvas"});if(!assemblyContext(context) || !isWritableContext(context,context.screenId) || (element.value!=="base" && !fresh.themes.some(item=>item.id===element.value)))return;invalidateContext();const changed=captureContext(modalView);stampControls();void command({type:"theme",value:element.value},changed).catch(value=>{if(isContextCurrent(changed))showError(value);});}
    if (!taskId && element.matches("[data-ud-variation]")) newSettings.variation[element.dataset.udVariation] = element.value;
    if (element.matches("[data-ud-assign-screen]")) {const panel=assignmentControls(element);if(!panel || element!==panel.screen)return;const parts = state().screens.find(s => s.id === element.value)?.parts || []; panel.part.innerHTML = options({"": "Общий вид", ...Object.fromEntries(parts.map(p => [p.id, p.title || p.id]))}, "");panel.part.value="";}
    if (element.matches("[data-ud-model],[data-ud-effort]")) {
      const key = element.dataset.udModel || element.dataset.udEffort, profiles = structuredClone((state()?.settings || newSettings).profiles);
      profiles[key] = {modelId: modal.querySelector(`[data-ud-model="${key}"]`).value, reasoningEffort: element.dataset.udModel ? "" : element.value};
      if(taskId){
        const stillEditing=()=>isContextCurrent(context)&&element.isConnected;
        element.disabled=true;
        void command({type:"settings",settings:{profiles:{[key]:profiles[key]}},expectedSettingsRevision:element.dataset.udSettingsRevision},context)
          .then(next=>{if(next&&stillEditing())renderSettingsModal("models");})
          .catch(failure=>{if(stillEditing())showDesignSettingsFailure(modal.querySelector('[data-ud-settings-error]'),failure);})
          .finally(()=>{if(element.isConnected)element.disabled=false;});
      }else{newSettings.profiles=profiles;renderSettingsModal("models");}
    }
  });
  let pan = null;
  roots.canvas.addEventListener("pointerdown", event => {
    if(window.CanvasUiKit?.isInteractive(event.target))return;
    if (!active) return;
    const surface = event.target.closest(".ui-design-surface"); if (!surface) return;
    if (event.button === 1) {event.preventDefault(); pan = {pointerId: event.pointerId, x: event.clientX, y: event.clientY, left: surface.scrollLeft, top: surface.scrollTop, surface}; surface.setPointerCapture(event.pointerId);}
    else if (event.button === 0 && mode === "detailed" && event.target.closest("[data-ud-group-drag]") && !event.target.closest("button")) {const group = event.target.closest(".ui-design-screen-group"); pan = {pointerId: event.pointerId, x: event.clientX, y: event.clientY, group, left: parseFloat(group.style.left) || 0, top: parseFloat(group.style.top) || 0}; group.setPointerCapture(event.pointerId);}
  });
  roots.canvas.addEventListener("pointermove", event => {if (!pan || event.pointerId !== pan.pointerId) return; if (pan.surface) {pan.surface.scrollLeft = pan.left - (event.clientX - pan.x); pan.surface.scrollTop = pan.top - (event.clientY - pan.y);} else {pan.group.style.left = pan.left + (event.clientX - pan.x) / zoom + "px"; pan.group.style.top = pan.top + (event.clientY - pan.y) / zoom + "px";}});
  roots.canvas.addEventListener("pointerup", event => {if (!pan || pan.pointerId !== event.pointerId) return; const ended = pan; pan = null; if (ended.group) void command({type: "move-group", groupId: ended.group.dataset.groupId, position: {x: parseFloat(ended.group.style.left), y: parseFloat(ended.group.style.top)}}).catch(showError);});
  function zoomBy(direction) {zoom = Math.max(.3, Math.min(2, zoom * (direction > 0 ? 1.12 : 1 / 1.12))); const plane = roots.canvas.querySelector(".ui-design-plane"); if (plane) plane.style.zoom = zoom; document.getElementById("zoomLabel").textContent = Math.round(zoom * 100) + "%";}
  function openShell(route={}){invalidateContext();stopWorkingFrame();newTitle="";newSettings=null;overview=null;detail=null;taskId=route.taskId||null;role=route.role in roles?route.role:"advisor";mode=route.mode==="detailed"?"detailed":"compact";screenId=route.screenId||null;const ready=activate(route);activationReady=ready;return host.deferActivation(()=>ready,()=>{void close();openShell(route);});}
  async function openSettings({projectId,taskId:requestedTask}={}){const captured=binding(),ready=activationReady;if(ready&&await ready===false)throw Error('Открытие родных сведений UI-дизайна отменено.');const context=captureContext();if(!active||bindingId()!==projectId||captured.projectId!==projectId||context.binding.projectId!==projectId||context.binding.contextEpoch!==captured.contextEpoch||taskId!==requestedTask||state()?.taskId!==requestedTask||!isContextCurrent(context))throw Error('Настройки относятся к другому проекту или задаче UI-дизайна.');if(modal.open&&modalView?.kind!=='models')throw Error('Сначала закройте открытый просмотр UI-дизайна.');if(!modal.open){const fresh=await api.detail(requestedTask);if(!isContextCurrent(context)||fresh.state?.taskId!==requestedTask)throw Error('Проект или задача изменились до открытия настроек UI-дизайна.');detail=fresh;confirmedDetail++;openModal('models');}return {opened:true,projectId,taskId:requestedTask,scope:'future-task-models'};}
  window.UiDesignMode = {openSettings,openShell, prepare, activate, close, capture, zoomBy, resetZoom: () => {zoom = 1; renderCanvas();}, get zoomPercent() {return Math.round(zoom*100);}, get active() {return active;}};
  window.addEventListener("vsc-project-opened", () => void close());
  function changeCanvasScreen(id){if(id!==null&&!displayScreens().some(screen=>screen.id===id))return;invalidateContext();screenId=id;renderCanvas();renderLeft();persist();}
  window.CanvasContextMenus?.register({id:'ui-design',label:'UI-дизайн',roots:()=>[roots.canvas,roots.right],active:()=>active&&host.activeOwner===owner,
    context:()=>[epoch,taskId,generation],resolve:event=>({materialId:event.target.closest?.('[data-ud-material]')?.dataset.udMaterial||selected,udContext:captureContext({origin:'current',view:'canvas'}),opener:event.target}),
    items:ctx=>{const {command,section}=window.CanvasContextMenuProviders;
      const perform=(action,id=null)=>act(action,ctx.opener,ctx.udContext,id);
      const items=[];
      if(ctx.materialId&&resolveDescriptor(readContext(),'material',ctx.materialId)?.available)items.push(command('UD-02:'+ctx.materialId,'Открыть материал','document',()=>perform('eye',ctx.materialId)));
      items.push(command('UD-01:preview','Предпросмотр','preview',()=>perform('preview'),{disabled:!taskId,reason:!taskId?'Выберите задачу UI-дизайна':''}),
        command('UD-01:library','Демонстрации','library',()=>perform('library'),{disabled:!taskId}),
        command('UD-01:compare','Сравнить материалы','compare',()=>perform('compare'),{disabled:comparisonItems(ctx.udContext).length<2,reason:'Выберите минимум два пригодных материала'}));
      const screens=state()?.screens||[];if(screens.length)items.push(section('ud:screens','Экран','groups',screens.map(screen=>command('ud:screen:'+screen.id,screen.title||screen.id,'groups',()=>{if(isContextCurrent(ctx.udContext))changeCanvasScreen(screen.id);},{current:screen.id===screenId}))));
      return items;
    }});
})();

