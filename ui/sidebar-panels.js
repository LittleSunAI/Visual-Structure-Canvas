/* Shared presentation only. Commands, revisions and task ownership remain with each tool. */
(function () {
  'use strict';
  const views = new WeakMap(),renderOwners=new WeakMap();
  const identityAttributes = ['id', 'name', 'data-workflow-settings-task', 'data-workflow-settings-session', 'data-sidebar-page', 'data-sidebar-tab', 'data-project-quick-setting', 'data-project-quick-check', 'data-project-capsule', 'data-project-document', 'data-testing-task', 'data-cleanup-session', 'data-logging-operation', 'data-autotests-run'];
  function key(node) {
    if (node.nodeType !== 1) return node.nodeType + ':' + (node.nodeType === 3 ? '#text' : node.nodeName);
    for (const name of identityAttributes) if (node.hasAttribute(name)) return node.tagName + ':' + name + ':' + node.getAttribute(name);
    if (node.matches('label')) { const field = node.querySelector('input,select,textarea'); if (field) return 'LABEL:' + fieldKey(field); }
    return node.tagName + ':' + (node.getAttribute('class') || '');
  }
  function fieldKey(node) { return [...node.attributes].filter(a => a.name.startsWith('data-') || ['id','name'].includes(a.name)).map(a => a.name + '=' + a.value).join('|'); }
  function patch(current, next) {
    if (current.nodeType !== 1) { if (current.nodeValue !== next.nodeValue) current.nodeValue = next.nodeValue; return; }
    const active = document.activeElement === current;
    const incomingValue=['INPUT','TEXTAREA','SELECT'].includes(current.tagName)?next.value:undefined,incomingChecked=next.checked;
    const open = current.tagName === 'DETAILS' ? current.open : null;
    const invalidNote=fieldErrors.get(current);
    for (const attr of [...current.attributes]) if (!next.hasAttribute(attr.name) && attr.name !== 'open' && !(invalidNote&&['aria-invalid','aria-describedby'].includes(attr.name))) current.removeAttribute(attr.name);
    for (const attr of next.attributes) if (attr.name !== 'open' && current.getAttribute(attr.name) !== attr.value) current.setAttribute(attr.name, attr.value);
    children(current, next);
    if (open !== null) current.open = open;
    if (current.tagName === 'INPUT') {
      current.checked = incomingChecked;
      if (!active && current.value !== incomingValue) current.value = incomingValue;
    } else if (['TEXTAREA','SELECT'].includes(current.tagName) && !active && current.value !== incomingValue) current.value = incomingValue;
    if(invalidNote){if(current.validity?.valid)clearFieldError(current);else{current.setAttribute('aria-invalid','true');const described=(current.getAttribute('aria-describedby')||'').split(/\s+/).filter(Boolean);if(!described.includes(invalidNote.id))described.push(invalidNote.id);current.setAttribute('aria-describedby',described.join(' '));}}
  }
  function children(current, next) {
    const available = [...current.childNodes];
    let cursor = current.firstChild;
    for (const wanted of [...next.childNodes]) {
      const index = available.findIndex(node => node.nodeType === wanted.nodeType && key(node) === key(wanted));
      let node;
      if (index < 0) node = wanted;
      else { node = available.splice(index, 1)[0]; patch(node, wanted); }
      if (node !== cursor) current.insertBefore(node, cursor);
      cursor = node.nextSibling;
    }
    for (const node of available) {const field=errorFields.get(node);if(field&&current.contains(field)&&!field.validity.valid)continue;node.remove();}
  }
  const layouts = {
    cleanup:{container:'.cleanup-stack',list:'[data-cleanup-session]',title:'Запуски',newTitle:'Новая очистка',titleKey:'sidebar.runs',newKey:'sidebar.newCleanup',gear:'[data-cleanup-settings]'},
    logging:{container:'.logging-pane',list:'.logging-operations',title:'Добавления',newTitle:'Новое добавление',titleKey:'sidebar.loggingAdditions',newKey:'sidebar.newLoggingAddition',gear:'[data-logging-settings]'},
    testing:{container:null,list:'.testing-list-tools',title:'Задачи',newTitle:'Новая задача',titleKey:'nav.tasks',newKey:'nav.newTask'},
    autotests:{container:'.autotests-pane',list:'.autotests-runs',title:'Запуски',newTitle:'Новый запуск',titleKey:'sidebar.runs',newKey:'sidebar.newRun',gear:'[data-autotests-settings]'}
  };
  function prepare(fragment, kind, value) {
    const layout=layouts[kind];if(!layout)return;
    const container=layout.container?fragment.querySelector(layout.container):fragment;
    if(!container)return;
    let first=container.querySelector(layout.list);
    // Empty native lists still have their heading, and remain accessible.
    if(!first&&kind==='cleanup')first=[...container.children].find(node=>node.matches('.cleanup-head')&&node.querySelector('h3'));
    if(!first)return;
    while(first.parentNode!==container&&first.parentNode!==null)first=first.parentNode;
    if(first.previousElementSibling?.matches('.cleanup-head,.logging-subhead,.autotests-section-title'))first=first.previousElementSibling;
    const newPage=document.createElement('div'),listPage=document.createElement('div');
    newPage.className=listPage.className='sidebar-page';newPage.dataset.sidebarPage='new';listPage.dataset.sidebarPage='list';
    const gear=layout.gear?container.querySelector(layout.gear):null;
    let inList=false;
    for(const node of [...container.childNodes]){if(node===first)inList=true;(inList?listPage:newPage).append(node);}
    if(kind==='testing'){
      const scope=newPage.querySelector('[data-testing-scope]'),setup=newPage.querySelector('[data-testing-setup]');
      if(scope){scope.closest('label').hidden=true;if(scope.value==='selected'&&setup){setup.querySelector('summary').textContent='Настройки выбранной задачи';setup.querySelector('summary').dataset.i18nKey='sidebar.selectedTaskSettings';listPage.append(setup);}}
    }
    const heading=newPage.querySelector('.cleanup-head,.logging-head,.autotests-head');
    if(heading){for(const action of [...heading.querySelectorAll('button')]){if(action===gear)continue;newPage.prepend(action);}heading.remove();}
    const bar=document.createElement('nav');bar.className='canvas-sidebar-tabs';bar.setAttribute('role','tablist');bar.setAttribute('aria-label','Левая панель');bar.dataset.i18nAriaLabel='shell.leftPanel';
    for(const [id,title]of [['new',layout.newTitle],['list',layout.title]]){const button=document.createElement('button');button.type='button';button.setAttribute('role','tab');button.dataset.sidebarTab=id;button.dataset.i18nKey=id==='new'?layout.newKey:layout.titleKey;button.textContent=title;button.setAttribute('aria-selected',String(value===id));button.tabIndex=value===id?0:-1;bar.append(button);}
    if(gear){gear.classList.add('sidebar-gear');bar.append(gear);}
    newPage.hidden=value!=='new';listPage.hidden=value!=='list';container.append(bar,newPage,listPage);
  }
  function set(root, html, options={}) {
    if(options.ownerKey!==undefined){if(renderOwners.has(root)&&renderOwners.get(root)!==options.ownerKey){if(root.contains(document.activeElement))document.activeElement.blur();root.replaceChildren();}renderOwners.set(root,options.ownerKey);}
    let view=views.get(root);
    const template = document.createElement('template'); template.innerHTML = html;
    if(options.kind==='ui-design')groupDetails(template.content);
    if(options.kind&&options.side==='left'&&!options.taskSelector){
      if(!view||view.kind!==options.kind||options.ownerKey!==undefined&&view.ownerKey!==options.ownerKey){view={kind:options.kind,value:options.selected||'new',ownerKey:options.ownerKey};views.set(root,view);}
      prepare(template.content,options.kind,view.value);
    }
    if(options.kind==='ui-design'&&options.side==='right'){if(!view||view.kind!=='ui-design-right'){view={kind:'ui-design-right',value:'work'};views.set(root,view);}designRight(template.content,view.value);}
    if(options.taskSelector){
      const config=options.taskSelector,native=template.content.querySelector(config.selector),selected=native?.value?'list':'new';
      const sameOwner=selectorOwners.get(root)===config.ownerKey;
      if(!sameOwner&&selectorOwners.has(root)&&root.contains(document.activeElement))document.activeElement.blur();
      const value=sameOwner&&view?.nativeSelector?view.value:selected;
      taskSelector(template.content,config);
      for(const page of template.content.querySelectorAll('[data-sidebar-page]'))page.hidden=page.dataset.sidebarPage!==value;
      for(const tab of template.content.querySelectorAll('[data-sidebar-tab]'))tab.setAttribute('aria-selected',String(tab.dataset.sidebarTab===value));
      view={value,nativeSelector:config.selector,newSelector:config.newSelector};views.set(root,view);selectorOwners.set(root,config.ownerKey);
    }
    children(root, template.content);
    window.CanvasI18n?.bindMarked(root);
    if(options.taskSelector){bindPrepared(root);bindTaskButtons(root,options.taskSelector.selector);}
    if(options.kind==='ui-design'&&options.side==='right')bindPrepared(root);
    if(options.kind&&options.side==='left')bindPrepared(root);
    window.SidebarHelp?.refresh();
  }
  const bound=new WeakSet();
  function bindPrepared(root){
    if(bound.has(root))return;bound.add(root);
    root.addEventListener('keydown',event=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)||!event.target.matches('[data-sidebar-tab]'))return;const buttons=[...event.target.parentNode.querySelectorAll('[data-sidebar-tab]')],index=buttons.indexOf(event.target);if(index<0)return;event.preventDefault();const next=event.key==='Home'?0:event.key==='End'?buttons.length-1:(index+(event.key==='ArrowRight'?1:-1)+buttons.length)%buttons.length;buttons[next].click();buttons[next].focus();});
    root.addEventListener('click',event=>{const button=event.target.closest('[data-sidebar-tab]');if(!button)return;const view=views.get(root);if(!view)return;if(button.dataset.sidebarTab==='new'&&view.kind==='testing'){const scope=root.querySelector('[data-testing-scope]');if(scope?.value==='selected'){scope.value='new';scope.dispatchEvent(new Event('change',{bubbles:true}));return;}}if(button.dataset.sidebarTab==='new'&&view.nativeSelector&&root.querySelector(view.nativeSelector)?.value){root.querySelector(view.newSelector)?.click();return;}view.value=button.dataset.sidebarTab;for(const page of root.querySelectorAll('[data-sidebar-page]'))page.hidden=page.dataset.sidebarPage!==view.value;for(const tab of root.querySelectorAll('[data-sidebar-tab]')){const on=tab.dataset.sidebarTab===view.value;tab.setAttribute('aria-selected',String(on));tab.tabIndex=on?0:-1;}});
  }
  function select(root, value) {
    const view = views.get(root); if (!view?.pages?.has(value)) return;
    view.value = value;
    for (const [name, page] of view.pages) page.hidden = name !== value;
    for (const tab of view.tabs.children) { const selected = tab.dataset.sidebarTab === value; tab.setAttribute('aria-selected', String(selected)); tab.tabIndex = selected ? 0 : -1; }
  }
  function tabs(root, definitions, { selected, label, onSelect } = {}) {
    let view = views.get(root);
    if (!view?.tabs?.isConnected) {
      const bar = document.createElement('nav'); bar.className = 'canvas-sidebar-tabs'; bar.setAttribute('role','tablist'); bar.setAttribute('aria-label',label??'Раздел панели');
      if(label===undefined)bar.dataset.i18nAriaLabel='sidebar.section';
      view = { tabs:bar, pages:new Map(), value:definitions.some(item=>item.key===view?.value)?view.value:(selected || definitions[0]?.key) }; views.set(root,view);
      bar.addEventListener('click',event => { const tab=event.target.closest('[data-sidebar-tab]'); if(tab&&onSelect?.(tab.dataset.sidebarTab)!==false)select(root,tab.dataset.sidebarTab); });
      bar.addEventListener('keydown',event => { if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return; const buttons=[...bar.querySelectorAll('[data-sidebar-tab]')],index=buttons.indexOf(document.activeElement);if(index<0)return;event.preventDefault();const next=event.key==='Home'?0:event.key==='End'?buttons.length-1:(index+(event.key==='ArrowRight'?1:-1)+buttons.length)%buttons.length;buttons[next].click();buttons[next].focus(); });
      root.prepend(bar);
    }
    for (const def of definitions) {
      let button = [...view.tabs.children].find(item => item.dataset.sidebarTab === def.key);
      if (!button) { button=document.createElement('button');button.type='button';button.dataset.sidebarTab=def.key;button.setAttribute('role','tab');view.tabs.append(button); }
      button.textContent=def.title;if(def.localeKey)button.dataset.i18nKey=def.localeKey;view.pages.set(def.key,def.page);def.page.dataset.sidebarPage=def.key;
    }
    select(root,view.pages.has(view.value)?view.value:definitions[0].key);
    window.CanvasI18n?.bindMarked(root);
  }
  function refresh(root){const view=views.get(root);if(view?.pages)select(root,view.value);}
  const selectorOwners=new WeakMap();
  function taskSelector(root,{selector,container,createSelector,newSelector,ownerKey}){
    const native=root.querySelector(selector),body=container?root.querySelector(container):root;if(!native||!body)return;
    const current=native.value,items=[...native.options].filter(option=>option.value),create=createSelector?body.querySelector(createSelector):null;
    const list=document.createElement('section'),fresh=document.createElement('section'),form=document.createElement('section');list.className=fresh.className='sidebar-page';form.className='sidebar-native-settings';
    native.hidden=true;list.append(native);
    for(const option of items){const button=document.createElement('button');button.type='button';button.className='canvas-task-choice'+(option.value===current?' selected':'');button.dataset.nativeTaskChoice=option.value;const title=document.createElement('strong');title.textContent=option.textContent;button.append(title);button.onclick=()=>{if(native.value===option.value)return;native.value=option.value;native.dispatchEvent(new Event('change',{bubbles:true}));};list.append(button);}
    if(!items.length){const empty=document.createElement('p');empty.className='project-mode-empty';empty.textContent='Задач пока нет.';empty.dataset.i18nKey='sidebar.noTasks';list.append(empty);}
    if(create)fresh.append(create);
    for(const node of [...body.childNodes])if(node!==list&&node!==fresh)form.append(node);
    if(current){const details=document.createElement('details');details.className='sidebar-section';const summary=document.createElement('summary');summary.textContent='Настройки выбранной задачи';summary.dataset.i18nKey='sidebar.selectedTaskSettings';details.append(summary,form);list.append(details);}else fresh.append(form);
    body.append(fresh,list);
    tabs(body,[{key:'new',title:'Новая задача',localeKey:'nav.newTask',page:fresh},{key:'list',title:'Задачи',localeKey:'nav.tasks',page:list}],{selected:current?'list':'new',onSelect:key=>{if(key!=='new'||!native.value)return;const newButton=newSelector?root.querySelector(newSelector):null;if(newButton)newButton.click();else{native.value='';native.dispatchEvent(new Event('change',{bubbles:true}));}return false;}});
    if(selectorOwners.get(root)!==ownerKey){selectorOwners.set(root,ownerKey);select(body,current?'list':'new');}
  }
  function bindTaskButtons(root,selector){const native=root.querySelector(selector);if(!native)return;for(const button of root.querySelectorAll('[data-native-task-choice]'))button.onclick=()=>{if(native.value===button.dataset.nativeTaskChoice)return;native.value=button.dataset.nativeTaskChoice;native.dispatchEvent(new Event('change',{bubbles:true}));};}
  function designRight(fragment,value){
    const history=fragment.querySelector('[data-ud-section="p6-jobs-history"]'),documents=fragment.querySelector('[data-ud-section="p6-documents"]');
    const work=document.createElement('section'),past=document.createElement('section'),docs=document.createElement('section');
    work.className=past.className=docs.className='sidebar-page';work.dataset.sidebarPage='work';past.dataset.sidebarPage='history';docs.dataset.sidebarPage='documents';
    if(history)past.append(history);if(documents)docs.append(documents);work.append(...fragment.childNodes);
    const heading=work.querySelector(':scope>h3');
    if(heading){
      const info=document.createElement('section'),header=document.createElement('header'),body=document.createElement('div');
      info.className='sidebar-section';body.className='sidebar-section-body';
      header.append(...heading.childNodes);
      info.append(header,body);heading.before(info);
      let node=heading.nextSibling;heading.remove();
      while(node&&!node.matches?.('details')){const next=node.nextSibling;body.append(node);node=next;}
    }
    const bar=document.createElement('nav');bar.className='canvas-sidebar-tabs';bar.setAttribute('role','tablist');bar.setAttribute('aria-label','Правая панель UI-дизайна');bar.dataset.i18nAriaLabel='design.rightPanel';
    for(const [id,title]of [['work','Работа'],['documents','Документы'],['history','История']]){const button=document.createElement('button');button.type='button';button.dataset.sidebarTab=id;button.dataset.i18nKey='nav.'+id;button.setAttribute('role','tab');button.textContent=title;button.setAttribute('aria-selected',String(value===id));bar.append(button);}
    for(const button of bar.querySelectorAll('button')){button.title=button.textContent;button.dataset.i18nTitle=button.dataset.i18nKey;}
    const gear=document.createElement('button');gear.type='button';gear.className='sidebar-gear';gear.dataset.udAction='models';gear.title='Модели UI-дизайна';gear.setAttribute('aria-label',gear.title);gear.dataset.i18nAriaLabel=gear.dataset.i18nTitle='design.rightPanelModels';gear.textContent='⚙';bar.append(gear);
    for(const page of [work,docs,past])page.hidden=page.dataset.sidebarPage!==value;
    fragment.append(bar,work,docs,past);
  }
  function groupDetails(fragment){
    for(const details of fragment.querySelectorAll('details')){const summary=details.querySelector(':scope>summary');if(!summary||details.querySelector(':scope>.sidebar-section-body'))continue;details.classList.add('sidebar-section');const body=document.createElement('div');body.className='sidebar-section-body';for(const node of [...details.childNodes])if(node!==summary)body.append(node);if(!body.textContent.trim()&&[...body.children].every(node=>node.tagName==='DIV'&&!node.childNodes.length))body.hidden=true;details.append(body);}
  }
  function compactModels(root){
    if(!root)return;
    const shared=root.querySelector('.settings-model-card [data-settings-field="reasoningEffort"]');
    if(shared){const label=shared.closest('label'),grid=shared.closest('.settings-model-grid');if(label&&grid&&!root.querySelector('.canvas-shared-reasoning')){label.classList.add('canvas-shared-reasoning');const title=document.createElement('span');title.textContent='Рассуждение для всех ролей';title.dataset.i18nKey='models.sharedReasoning';label.prepend(title);grid.before(label);}}
    for(const card of root.querySelectorAll('.settings-model-card,.cleanup-model,.logging-model,.autotests-model')){
      if(!card.querySelector('input,select'))continue;
      root.classList.add('canvas-model-settings');card.classList.add('canvas-model-row');
      const title=card.querySelector('.check-role-title,header,:scope>strong');if(title){title.classList.add('canvas-model-title');const help=[...card.querySelectorAll('.settings-help-popover p,header small,.check-role-title small')].map(node=>node.textContent.trim());const button=card.querySelector('[data-logging-help]');if(button)help.push(button.dataset.loggingHelp);if(help.length){title.title=help.join('\n');title.setAttribute('aria-description',help.join(' '));}}
      for(const help of card.querySelectorAll('.settings-help-trigger,.settings-help-popover,.logging-help'))help.hidden=true;
    }
    for(const grid of root.querySelectorAll('.settings-model-grid,.cleanup-model-grid,.logging-model-grid'))if(grid.querySelector('.canvas-model-row')){
      grid.classList.add('canvas-model-table');
      if(!grid.previousElementSibling?.classList.contains('canvas-model-head')){const head=document.createElement('div');head.className='canvas-model-head';for(const [title,key]of (shared?[['Роль','models.columnRole'],['Модель','settings.model']]:[['Роль','models.columnRole'],['Модель','settings.model'],['Рассуждение','settings.reasoning']])){const span=document.createElement('span');span.textContent=title;span.dataset.i18nKey=key;head.append(span);}grid.before(head);}
    }
    window.CanvasI18n?.bindMarked(root);
  }
  // Only reuse a fully identical view of the same native owner. A missing
  // anchor means another renderer took over the root and forces a fresh render.
  const staticViews=new WeakMap();
  function unchangedView(root,html,{owner,key,anchor}={}){
    const previous=staticViews.get(root);
    if(previous&&previous.owner===owner&&previous.key===key&&previous.html===html&&previous.anchor?.isConnected&&root.contains(previous.anchor))return false;
    root.innerHTML=html;
    staticViews.set(root,{owner,key,html,anchor:root.querySelector(anchor)});
    return true;
  }
  function adopt(root,source){children(root,source);}
  const rightHeaders=new WeakSet();
  function rightHeader(root,{tabs,head,gear}={}){
    const bar=root.querySelector(tabs);if(!bar)return;
    bar.classList.add('canvas-sidebar-tabs');bar.setAttribute('role','tablist');
    if(!rightHeaders.has(root)){rightHeaders.add(root);root.addEventListener('keydown',event=>{
      if(!event.target.matches('[role="tab"]')||!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
      const choices=[...event.target.parentElement.querySelectorAll('[role="tab"]:not(:disabled)')],index=choices.indexOf(event.target);if(index<0)return;event.preventDefault();const next=event.key==='Home'?0:event.key==='End'?choices.length-1:(index+(event.key==='ArrowRight'?1:-1)+choices.length)%choices.length;choices[next].click();choices[next].focus();
    });}

    for(const button of bar.querySelectorAll('button:not(.sidebar-gear)')){
      const translated=button.querySelector('[data-i18n-key]');if(translated&&window.CanvasI18n?.getState().applied){window.CanvasI18n.bind(button,translated.dataset.i18nKey,{attribute:'title'});window.CanvasI18n.bind(button,translated.dataset.i18nKey,{attribute:'aria-label'});}
      if(!button.title)button.title=button.textContent.trim();
      button.setAttribute('role','tab');
      const selected=button.getAttribute('aria-selected')??button.getAttribute('aria-pressed')??String(button.classList.contains('active'));
      button.setAttribute('aria-selected',selected);button.tabIndex=selected==='true'?0:-1;
    }
    const heading=head?root.querySelector(head):null,settings=gear?root.querySelector(gear):null;
    if(settings){settings.classList.add('sidebar-gear');settings.setAttribute('aria-label',settings.title||'Настройки');settings.title=settings.getAttribute('aria-label');settings.textContent='⚙';bar.append(settings);settings.removeAttribute('role');settings.removeAttribute('aria-selected');settings.removeAttribute('tabindex');}
    if(heading){
      const caption=heading.querySelector('h2,strong');
      if(caption&&['Автотесты','Состояние очистки','Работа','Чаты работников','История','Чаты очистки','История очистки'].includes(caption.textContent.trim()))caption.remove();
      if(!heading.textContent.trim()&&!heading.children.length)heading.remove();
      else {heading.classList.add('sidebar-context-line');heading.before(bar);}
    }
    window.CanvasI18n?.bindMarked(root);
  }
  const fieldErrors=new WeakMap(),errorFields=new WeakMap();let errorSequence=0,invalidFocusPending=false;
  function clearFieldError(field){field.removeAttribute('aria-invalid');const note=fieldErrors.get(field);if(!note)return;const described=(field.getAttribute('aria-describedby')||'').split(/\s+/).filter(id=>id&&id!==note.id);if(described.length)field.setAttribute('aria-describedby',described.join(' '));else field.removeAttribute('aria-describedby');note.remove();errorFields.delete(note);fieldErrors.delete(field);}
  document.addEventListener('invalid',event=>{
    const field=event.target;if(!field.matches?.('input,select,textarea')||!field.closest('.app'))return;
    field.setAttribute('aria-invalid','true');
    let note=fieldErrors.get(field);if(!note){note=document.createElement('span');note.className='sidebar-field-error';note.id='sidebar-field-error-'+(++errorSequence);note.setAttribute('role','alert');field.after(note);fieldErrors.set(field,note);errorFields.set(note,field);field.setAttribute('aria-describedby',[field.getAttribute('aria-describedby'),note.id].filter(Boolean).join(' '));}
    note.textContent=field.validationMessage;
    for(let node=field.parentElement;node;node=node.parentElement)if(node.tagName==='DETAILS')node.open=true;
    if(!invalidFocusPending){invalidFocusPending=true;queueMicrotask(()=>{invalidFocusPending=false;if(!field.isConnected)return;const page=field.closest('[data-sidebar-page]');if(page?.hidden){let root=page.parentElement;while(root&&!root.querySelector(':scope>.canvas-sidebar-tabs'))root=root.parentElement;if(root)select(root,page.dataset.sidebarPage);}field.focus({preventScroll:true});field.scrollIntoView({block:'nearest'});});}
  },true);
  document.addEventListener('input',event=>{const field=event.target;if(field.getAttribute?.('aria-invalid')==='true'&&field.validity?.valid)clearFieldError(field);});
  window.SidebarPanels = Object.freeze({ set, tabs, select, refresh, taskSelector, compactModels, rightHeader, adopt, bindTaskButtons, unchangedView });
})();
