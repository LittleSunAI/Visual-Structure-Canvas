"use strict";
((global)=>{
  const kit=global.CanvasUiKit;if(!kit)throw new Error('CanvasUiKit must load before its adapters.');
  const watched=new WeakMap();let maps=null;
  const btn=(node,icon,label,primary=false)=>node?{kind:'button',node,icon,label,primary}:null;
  const sel=(node,label,icon,labelKey)=>node?{kind:'select',node,label,icon,labelKey}:null;
  const menu=items=>({kind:'menu',label:'Вид',labelKey:'shell.canvas.view',icon:'view',items:items.filter(Boolean)});
  const group=(items,label,segmented=false)=>({kind:'group',items:items.filter(Boolean),label,segmented});
  function choice(buttons,label){
    const n=document.createElement('select');n.setAttribute('aria-label',label);
    for(const [i,b]of buttons.entries()){const o=document.createElement('option');o.value=String(i);o.textContent=b.textContent.trim();o.selected=b.classList.contains('active')||b.getAttribute('aria-pressed')==='true';o.disabled=b.disabled;n.append(o);}
    n.addEventListener('change',()=>buttons[Number(n.value)]?.click());return {node:n,buttons};
  }
  function contextKey(kind){const names={'ui-design':'UiDesignMode','project-content':'ProjectContentMode','project-workflow':'ProjectWorkspaceMode','project-checks':'ProjectWorkspaceMode','project-logging':'ProjectLoggingMode','project-autotests':'ProjectAutotestsMode','experimental-testing':'ExperimentalTestingMode','project-cleanup':'ProjectCleanupMode'};const state=global[names[kind]]?.capture?.()||{},binding=global.desktopAPI?.workspace?.binding?.()||{};return JSON.stringify([binding.projectId,binding.contextEpoch,kind,state.taskId,state.selectedTaskId,state.operationId]);}
  function decorate(root){for(const heading of root.querySelectorAll('[data-autotests-open-file]'))heading.dataset.canvasUiHeading='';for(const [selector,variant]of [['.node,.autotests-file,.cleanup-card','object'],['.content-group,.autotests-group,.ui-design-screen-group,.layout-item.layout-group','group'],['.project-document-sheet,.ia-document,.testing-document','document']])for(const node of root.querySelectorAll(selector))if(!node.hasAttribute('data-canvas-ui-variant'))kit.capsule(node,variant);for(const h of root.querySelectorAll('.node-head,.project-document-sheet>header,.content-group>header,.autotests-group>header,.testing-document>header,.cleanup-card>header,.ui-design-group-heading,.implementation-capsule-head'))kit.header(h);}
  function render(root,kind){
    if(!root.isConnected)return;decorate(root);
    const find=s=>root.querySelector(s),all=s=>[...root.querySelectorAll(s)];let toolbar,left=[],right=[],stash=[];
    if(kind==='ui-design'){
      toolbar=find(':scope>.ui-design-toolbar');if(!toolbar)return;
      const hasTask=Boolean(global.UiDesignMode?.capture?.().taskId);
      const designKey=key=>'design.canvas.'+key;
      const action=(id,label,titleKey)=>{
        const node=toolbar.querySelector('[data-ud-action='+id+']');
        if(!node)return null;
        if(id!=='compare'&&!hasTask)node.disabled=true;
        const disabledKey=id==='compare'?'needTwo':'needTask';
        if(node.disabled)node.title=id==='compare'?'Выберите минимум два пригодных материала для сравнения':'Сначала создайте или выберите задачу UI-дизайна';
        return {...btn(node,id,label,true),labelKey:designKey(id),titleKey:designKey(node.disabled?disabledKey:titleKey)};
      };
      left=[sel(toolbar.querySelector('[data-ud-screen]'),'Экран',undefined,designKey('screen'))];
      right=[
        {...group([action('preview','Предпросмотр','previewTitle'),action('library','Демонстрации','libraryTitle'),action('compare','Сравнить','compareTitle')],'Основные функции'),labelKey:designKey('functions')},
        {...menu([...toolbar.querySelectorAll('[data-ud-mode]')].map(node=>({...btn(node,null,node.textContent.trim()),labelKey:designKey(node.dataset.udMode)}))),labelKey:designKey('view')}
      ];
      // Canvas commands have one visible home. Keep independent chat utilities.
      for(const duplicate of global.WorkspaceModeHost?.roots.chat.querySelectorAll('.shared-chat-utilities [data-ud-action=preview],.shared-chat-utilities [data-ud-action=library]')||[])duplicate.hidden=true;
    }else if(kind==='project-content'){
      toolbar=find('.content-overlay-toolbar');if(!toolbar)return;
      left=[sel(toolbar.querySelector('[data-content-choice=set]'),'Набор',undefined,'content.choice.set'),sel(toolbar.querySelector('[data-content-choice=grouping]'),'Группировка',undefined,'content.choice.grouping')];
      const viewMenu=menu([
        sel(toolbar.querySelector('[data-content-choice=view]'),'Вид материалов',undefined,'content.materialView'),
        {...btn(toolbar.querySelector('[data-content-instructions]'),'outline','Показывать поручения'),labelKey:'content.showInstructions'},
        toolbar.querySelector('.content-type-filter'),toolbar.querySelector('[data-content-more]')
      ]);
      right=[
        {...btn(toolbar.querySelector('[data-content-add-selection]'),'check','В отобранное',true),labelKey:'content.addSelection'},
        {...viewMenu,labelKey:'content.choice.view'},
        {kind:'content-menu',label:'Поиск материалов',labelKey:'content.searchMaterialsField',icon:'search',node:toolbar.querySelector('[data-content-search]')}
      ];
    }else if(kind==='project-logging'){
      toolbar=find('.logging-map-toolbar');if(!toolbar)return;
      const views=[...toolbar.querySelectorAll('[data-logging-view]')],c=choice(views,'Проекция');
      const i18n=global.CanvasI18n;
      if(i18n?.getState().applied)for(const [index,option]of [...c.node.options].entries()){
        i18n.bind(option,'logging.canvas.view.'+views[index].dataset.loggingView);
      }
      stash.push(...c.buttons);left=[sel(c.node,'Проекция',undefined,'logging.canvas.projection')];
      const input=toolbar.querySelector('[data-logging-show-all]'),toggle=document.createElement('button');
      toggle.textContent='Все точки';toggle.setAttribute('aria-pressed',String(input.checked));toggle.addEventListener('click',()=>input.click());stash.push(input);
      const catalog={...btn(toolbar.querySelector('[data-logging-catalog]'),'catalog','Каталог',true),labelKey:'logging.canvas.catalog'};
      const journal={...btn(toolbar.querySelector('[data-logging-journal]'),'journal','Журнал',true),labelKey:'logging.canvas.journal'};
      const eventViews=[...toolbar.querySelectorAll('[data-logging-event-view]')].map(node=>({
        ...btn(node,null,node.textContent.trim()),labelKey:'logging.canvas.events.'+node.dataset.loggingEventView
      }));
      right=[
        {...group([catalog,journal],'Логирование'),labelKey:'app.logging'},
        {...menu([{...btn(toggle,'groups','Все точки'),labelKey:'logging.canvas.allPoints'},...eventViews]),labelKey:'logging.canvas.viewMenu'}
      ];
    }else if(kind==='project-autotests'){
      toolbar=find('.autotests-toolbar');if(!toolbar)return;const query=toolbar.querySelector('[data-autotests-query]');query.setAttribute('aria-label','Найти файл или проверку');
      left=[{kind:'content-menu',label:'Поиск файлов и проверок',labelKey:'autotests.canvas.searchControls',icon:'search',node:query}];right=[menu([...toolbar.querySelectorAll('[data-autotests-density]')])];
    }else if(kind==='experimental-testing'){
      toolbar=find('.testing-canvas-top');if(!toolbar)return;
      left=[{...group([...toolbar.querySelectorAll('[data-testing-view]')],'Представление тестирования',true),labelKey:'testing.canvas.views'}];
    }else if(kind==='project-workflow'){
      toolbar=find('.project-workflow-breadcrumbs');if(!toolbar)return;
      const owner=toolbar.querySelector('[data-project-nav-owner]');for(const o of owner.options){const key=({attachment:'workflow.view.sourceMaterials',advisor:'workflow.view.lane.advisor',thinker:'workflow.view.lane.thinker'})[o.value];o.textContent=({attachment:'Исходные материалы',advisor:'Документы Ассистента',thinker:'Документы Мыслителя'})[o.value]||o.textContent;if(key&&global.CanvasI18n?.getState().applied)global.CanvasI18n.bind(o,key);}
      for(const o of [...owner.options])if(!find(`.project-document-lane[data-project-owner="${o.value}"] .project-document-sheet`))o.remove();
      const documentChoice=toolbar.querySelector('[data-project-nav-document]');left=[owner.options.length?sel(owner,'Источник документов',undefined,'workflow.view.docSource'):null,documentChoice.options.length?sel(documentChoice,'Документ',undefined,'workflow.view.document'):null];
      const actionLabels={RESUME_RUN:'resume',PAUSE_RUN:'pause',STOP_RUN:'stop',MAP_REFRESH:'refreshMap'};
      const actions=[...toolbar.querySelectorAll('button')].map(node=>{
        const opensMap=node.hasAttribute('data-project-open-map');
        const key=opensMap?'openMap':actionLabels[node.dataset.projectWorkflowAction];
        return {...btn(node,opensMap?'groups':null,node.textContent.trim(),true),labelKey:key?'workflow.view.'+key:null};
      });
      right=[{...group(actions,'Управление внедрением'),labelKey:'workflow.view.canvasActions'},workflowReading(root)];
    }else if(kind==='project-checks'){
      find('.check-canvas-caption')?.remove();return;
    }else if(kind==='project-cleanup'){
      find('.cleanup-titlebar')?.remove();return;
    }else return;
    const previous=kit.get(root);const mounted=kit.mount({root,left:left.filter(Boolean),right:right.filter(v=>v?.kind!=='content-menu'||v.node),kind,contextKey:contextKey(kind)});
    if(stash.length)root.querySelector('.canvas-ui-native-store').append(...stash);
    toolbar.remove();root.dataset.canvasUiIntegrated=kind;
    // Empty groups must not draw a spare capsule.
    for(const n of mounted.shell.querySelectorAll('.canvas-ui-capsule:empty'))n.remove();
  }
  function workflowReading(root){
    return kit.documentTools({root,selected:()=>root.querySelector('.project-document-sheet.selected')||root.querySelector('.project-document-sheet'),identity:()=>{const binding=global.desktopAPI?.workspace?.binding?.()||{},route=global.ProjectWorkspaceMode?.capture?.()||{};return JSON.stringify([binding.projectId,route.taskId||route.selectedTaskId]);}});
  }
  function watch(root,kind){unwatch(root);const observer=new MutationObserver(()=>{if(!root.isConnected)return;render(root,kind);});observer.observe(root,{childList:true,subtree:true});watched.set(root,observer);render(root,kind);refreshMaps();}
  function unwatch(root){watched.get(root)?.disconnect();watched.delete(root);kit.unmount(root);delete root.dataset.canvasUiIntegrated;}
  function mountMaps(){
    const root=document.getElementById('viewport'),spaces=document.getElementById('ideaSpaceSwitch'),crumbs=document.getElementById('codeMapFolderBreadcrumbs'),text=document.getElementById('groupTextToggle'),groups=document.getElementById('status');if(!root||!spaces||!groups||maps)return;
    spaces.classList.add('canvas-ui-capsule','canvas-ui-segments','canvas-ui-bridge');for(const b of spaces.querySelectorAll('button'))kit.buttonLabel(b,b.textContent.trim());
    kit.segments(spaces);
    if(crumbs)crumbs.classList.add('canvas-ui-capsule','canvas-ui-bridge');
    maps=kit.mount({root,left:[spaces,crumbs].filter(Boolean),right:[menu([btn(groups,'groups','Только группы'),btn(text,'text','Скрыть текст групп')])],kind:'maps',contextKey:'maps'});refreshMaps();
  }
  function refreshMaps(){if(!maps)return;const app=document.getElementById('appShell');const visible=!global.WorkspaceModeHost?.activeOwner&&!app.classList.contains('ia-workbench-mode')&&document.getElementById('workspaceProjectsSurface')?.hidden!==false&&document.getElementById('workspaceControlCenterSurface')?.hidden!==false;maps.setVisible(visible);}
  function init(){mountMaps();const app=document.getElementById('appShell');if(app){app.classList.add('canvas-ui-enabled');new MutationObserver(refreshMaps).observe(app,{attributes:true,attributeFilter:['class','data-workspace-function']});}const canvas=document.getElementById('canvas');if(canvas){new MutationObserver(()=>decorate(canvas)).observe(canvas,{childList:true,subtree:true});decorate(canvas);}}
  global.CanvasUiAdapters={watch,unwatch,render,decorate,refreshMaps};
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
})(window);
