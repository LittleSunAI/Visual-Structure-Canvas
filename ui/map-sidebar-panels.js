/* Layout of the existing map controls. Their native nodes and handlers stay intact. */
(() => {
  'use strict';
  function mount(){
    const app=document.getElementById('appShell'),sidebar=document.getElementById('codeMapSidebar'),tabs=document.querySelector('#codeMapRightPanel .code-map-right-tabs');
    if(!app||!sidebar||!tabs||!window.SidebarPanels)return;
    function disclosure(section,open){
      if(!section)return;
      const title=section.querySelector(':scope>.code-map-control-title');if(!title)return;
      const details=document.createElement('details'),summary=document.createElement('summary'),body=document.createElement('div');details.className='sidebar-section';details.open=open;body.className='sidebar-section-body';
      summary.append(...title.childNodes);title.remove();body.append(...section.childNodes);details.append(summary,body);section.append(details);section.classList.add('canvas-map-disclosure');
    }
    disclosure(sidebar.querySelector('.code-map-index-section'),true);
    disclosure(document.getElementById('codeMapSearchSection'),false);
    document.getElementById('codeMapPresentationSection')?.classList.add('sidebar-section');
    sidebar.querySelector('.code-map-description-section')?.classList.add('sidebar-section');
    const model=document.getElementById('codeMapDescriptionModelSelect')?.closest('.code-map-description-field'),reasoning=document.getElementById('codeMapDescriptionReasoningSelect')?.closest('.code-map-description-field');
    if(!model||!reasoning)return;
    const dialog=document.createElement('dialog');dialog.className='project-settings-dialog canvas-map-model-dialog';dialog.id='codeMapModelsDialog';dialog.setAttribute('aria-label','Модель расшифровки карты кода');
    const form=document.createElement('form');form.method='dialog';form.innerHTML='<header><h2>Настройки · Карта кода</h2><button value="close" aria-label="Закрыть">×</button></header><section class="sidebar-section"><header>Расшифровка</header><div class="sidebar-section-body canvas-map-model-fields"></div></section><footer><button value="close">Закрыть</button></footer>';
    form.querySelector('.canvas-map-model-fields').append(model,reasoning);dialog.append(form);document.body.append(dialog);
    // These selectors keep their original immediate change listeners. No Save,
    // profile copy or new backend settings transaction is introduced here.
    const settings=document.createElement('button');settings.type='button';settings.dataset.codeMapSettings='';settings.className='sidebar-gear';settings.title='Настройки карты кода';settings.setAttribute('aria-label',settings.title);settings.textContent='⚙';settings.onclick=()=>{if(app.classList.contains('code-map-mode')&&!dialog.open)dialog.showModal();};tabs.append(settings);
    const locale=window.CanvasI18n;if(locale?.getState().applied){locale.bind(dialog,'codeMap.settingsAccessible',{attribute:'aria-label'});locale.bind(form.querySelector('h2'),'codeMap.settingsTitle');locale.bind(form.querySelector('section > header'),'codeMap.description');locale.bind(form.querySelector('header button'),'action.close',{attribute:'aria-label'});locale.bind(form.querySelector('footer button'),'action.close');locale.bind(settings,'codeMap.settingsAction',{attribute:'title'});locale.bind(settings,'codeMap.settingsAction',{attribute:'aria-label'});}
    window.SidebarPanels.rightHeader(document.getElementById('codeMapRightPanel'),{tabs:'.code-map-right-tabs',gear:'[data-code-map-settings]'});
    for(const help of document.querySelectorAll('[data-code-description-help]')){
      const target=help.closest('.code-map-description-field-title,.code-map-description-option-row,.code-map-description-scope-head,.code-map-description-heading');if(target){const update=()=>{target.title=window.getCodeMapDescriptionHelp?.(help.dataset.codeDescriptionHelp)||help.title;target.setAttribute('aria-description',target.title);};update();target.addEventListener('mouseenter',update);}help.hidden=true;
    }
    const implementation=document.getElementById('implementationLeftPanel'),implementationTabs=document.getElementById('implementationInspectorTabs'),profiles=document.getElementById('implementationRoleProfiles');
    let implementationDialog=null,searchPanel=null;
    if(implementation&&implementationTabs&&profiles){
      for(const detail of implementation.querySelectorAll(':scope>details')){detail.classList.add('sidebar-section');detail.querySelector(':scope>.implementation-left-group-body')?.classList.add('sidebar-section-body');}
      const search=implementation.querySelector('[data-implementation-left-group="search"]');
      if(search){search.hidden=true;searchPanel=document.createElement('section');searchPanel.className='implementation-sidebar-search sidebar-section-body';searchPanel.hidden=true;const fields=search.querySelector('.implementation-left-group-body');searchPanel.append(fields);implementationTabs.after(searchPanel);}
      implementationDialog=document.createElement('dialog');implementationDialog.className='project-settings-dialog implementation-models-dialog';implementationDialog.id='implementationModelsDialog';implementationDialog.setAttribute('aria-label','Модели реализации');
      const form=document.createElement('form');form.method='dialog';form.innerHTML='<header><h2>Настройки · Реализация</h2><button value="close" aria-label="Закрыть">×</button></header><section class="implementation-models-body"><h3>Модели ролей</h3></section><footer><button value="close">Закрыть</button></footer>';
      profiles.classList.add('settings-model-grid');for(const row of profiles.children){row.classList.add('settings-model-card');for(const label of row.querySelectorAll('label'))for(const node of [...label.childNodes])if(node.nodeType===3&&node.textContent.trim()){const span=document.createElement('span');span.className='sr-only';node.replaceWith(span);span.append(node);}}
      form.querySelector('section').append(profiles);implementationDialog.append(form);document.body.append(implementationDialog);window.SidebarPanels.compactModels(implementationDialog);
      const openModels=()=>{if(!implementation.hidden&&!implementationDialog.open)implementationDialog.showModal();};
      const modelButton=document.createElement('button');modelButton.type='button';modelButton.dataset.implementationRoleSettings='';modelButton.textContent='Модели ролей';modelButton.onclick=openModels;document.querySelector('#implementationModelChecks>.implementation-left-group-body').prepend(modelButton);
      const gear=document.createElement('button');gear.type='button';gear.className='sidebar-gear';gear.dataset.implementationRoleSettings='';gear.title='Настройки реализации';gear.setAttribute('aria-label',gear.title);gear.textContent='⚙';gear.onclick=openModels;implementationTabs.append(gear);window.SidebarPanels.rightHeader(document.getElementById('implementationInspectorPanel'),{tabs:'#implementationInspectorTabs',gear:'[data-implementation-role-settings]'});
      locale?.bind(implementationDialog,'im.roleSettingsAccessible',{attribute:'aria-label'});
      locale?.bind(form.querySelector('h2'),'im.roleSettingsTitle');
      locale?.bind(form.querySelector('h3'),'im.roleModels');
      locale?.bind(form.querySelector('header button'),'action.close',{attribute:'aria-label'});
      locale?.bind(form.querySelector('footer button'),'action.close');
      locale?.bind(modelButton,'im.roleModels');
      locale?.bind(gear,'im.roleSettingsAction',{attribute:'title'});
      locale?.bind(gear,'im.roleSettingsAction',{attribute:'aria-label'});
    }
    window.MapSidebarPanels=Object.freeze({syncImplementationSearch:tab=>{if(searchPanel)searchPanel.hidden=tab!=='search';}});
    const close=()=>{if(dialog.open)dialog.close();if(implementationDialog?.open)implementationDialog.close();};
    window.addEventListener('vsc-selected-project-committed',close);
    const scopeChanged=()=>{if(!app.classList.contains('code-map-mode')||app.dataset.workspaceTransition==='true'){if(dialog.open)dialog.close();}if(implementationDialog?.open&&(implementation?.hidden||app.dataset.workspaceTransition==='true'))implementationDialog.close();if(app.dataset.workspaceTransition==='true'&&(implementation?.contains(document.activeElement)||searchPanel?.contains(document.activeElement)||implementationDialog?.contains(document.activeElement)))document.activeElement.blur();};new MutationObserver(scopeChanged).observe(app,{attributes:true,attributeFilter:['class','data-workspace-transition']});if(implementation)new MutationObserver(scopeChanged).observe(implementation,{attributes:true,attributeFilter:['hidden']});
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mount,{once:true});else mount();
})();
