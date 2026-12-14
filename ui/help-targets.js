'use strict';
(()=>{
 const data=window.CanvasHelpContent;if(!data)throw Error('Help content must load before bindings');
 const entries=new Map(data.entries.map(e=>[e.id,e]));
 const toolKinds={workflow:'project-workflow',checks:'project-checks',testing:'experimental-testing',cleanup:'project-cleanup',logging:'project-logging',content:'project-content',design:'ui-design',autotests:'project-autotests'};
 const reverse=Object.fromEntries(Object.entries(toolKinds).map(([k,v])=>[v,k]));
 const binding=()=>{const b=window.desktopAPI?.workspace?.binding?.()||{};return {projectId:b.projectId||null,contextEpoch:b.contextEpoch??null,accountGeneration:b.accountGeneration??null};};
 function context(node){
  if(node?.closest?.('.canvas-help-center'))return 'help';
  if(document.querySelector('.journal-app'))return 'journal';
  if(node?.closest?.('#advisorCabinet'))return 'advisor';
  if(node?.closest?.('#workspaceControlCenterSurface'))return 'center';
  if(node?.closest?.('#interfaceSettingsModal'))return 'settings';
  if(node?.closest?.('#filePreviewOverlay'))return 'reading';
  if(node?.closest?.('#capsuleReaderModal'))return 'reading';
  const app=document.getElementById('appShell');if(app?.classList.contains('ia-workbench-mode'))return 'architect';
  if(app?.dataset.workspaceFunction&&reverse[app.dataset.workspaceFunction])return reverse[app.dataset.workspaceFunction];
  if(app?.classList.contains('code-map-mode'))return 'code';
  if(document.getElementById('ideaSpaceImplementation')?.getAttribute('aria-pressed')==='true')return 'realization';
  return 'ideas';
 }
 function activeContext(){const open=[...document.querySelectorAll('dialog[open],#advisorCabinet:not([hidden]),#interfaceSettingsModal.show,#capsuleReaderModal.show,#filePreviewOverlay:not([hidden])')].filter(n=>!n.classList.contains('canvas-help-center')).at(-1);return context(open);}
 function roots(c){
  const h=window.WorkspaceModeHost;
  if(toolKinds[c]){
   if(h?.app.dataset.workspaceFunction!==toolKinds[c])return [];
   const activeRoots=Object.values(h.roots).filter(n=>n.isConnected);
   if(c==='workflow')activeRoots.push(...document.querySelectorAll('dialog[open]:has([data-workflow-settings-form])'));
   return activeRoots;
  }
  const selectors={ideas:'#leftSidebar,#inspector,#viewport',realization:'#implementationLeftPanel,#implementationInspectorPanel,#implementationCanvasLayer',code:'#codeMapSidebar,#codeMapRightPanel,#viewport',architect:'.ia-workbench,#leftSidebar,#inspector',advisor:'#advisorCabinet',center:'#workspaceControlCenterSurface',settings:'#interfaceSettingsModal,dialog[open],.ui-design-modal,.implementation-models-dialog,.canvas-map-model-dialog',chat:'#codexChatPanel',reading:'#capsuleReaderModal,#filePreviewOverlay,.ia-workbench,.project-document-lane',help:'.canvas-help-center'};
  if(c==='journal')return [...document.querySelectorAll('.journal-app')];
  if(c==='architect'&&window.CanvasContextMenus?.debug().owner==='idea-architect'){
   return [...document.querySelectorAll(selectors.architect+',#canvasContextMenus:popover-open')];
  }
  return c==='shell'?[document]:[...document.querySelectorAll(selectors[c]||'body')];
 }
 function candidates(e,{hidden=false}={}){const found=new Set();for(const root of roots(e.context)){const nodes=[...(root.matches?.(e.selector)?[root]:[]),...root.querySelectorAll(e.selector)];for(const node of nodes){const visible=window.CanvasUiKit?.visibleControl?.(node)||node;if(hidden||window.GuidedTour?.clippedRect(visible))found.add(visible);}}return [...found];}
 const families=new Set(['checks.checker','checks.criteria','testing.views','testing.right','cleanup.categories','cleanup.right','logging.categories','logging.level','content.right','design.role','design.review-criteria','autotests.filter','autotests.right','code.description-scope','code.search','workflow.context','settings.model']);
 function commonGroup(nodes){if(!nodes.length)return null;for(let p=nodes[0].parentElement;p&&p!==document.body;p=p.parentElement){if(nodes.every(n=>p.contains(n))&&p.matches('nav,fieldset,[role="group"],[role="tablist"],.sidebar-section,.sidebar-field-grid,.check-checkers,.check-directions,.logging-categories,.autotests-filters,.autotests-checks,.code-map-description-scope,.code-map-search-domain,.project-settings-list'))return p;}return null;}
 function forNode(node){
  if(!node?.closest)return null;const tagged=node.closest('[data-help-id]');if(tagged&&entries.has(tagged.dataset.helpId))return {entry:entries.get(tagged.dataset.helpId),anchor:tagged};
  const at=node.closest('button,input,select,textarea,summary,a,[role="tab"],[role="switch"],label,.sidebar-toggle-row')||node;
  const c=context(at),contexts=new Set([c,'settings','chat','shell']);if(c==='help')contexts.add('help');let best=null,bestDistance=Infinity;
  for(const e of data.entries){if(e.hover===false||!contexts.has(e.context))continue;let anchor;
   const selector=e.hoverSelector||e.selector;
   try{anchor=at.matches(selector)?at:at.closest(selector);if(!anchor&&at.matches('label,.sidebar-toggle-row')){const control=at.querySelector('input,select,textarea');if(control?.matches(selector))anchor=at;}}catch{continue;}
   if(!anchor&&at.dataset?.helpNativeId){const token=at.dataset.helpNativeId;const native=[...document.querySelectorAll('.canvas-ui-native-store select')].find(n=>(n.id||n.name||[...n.attributes].find(a=>a.name.startsWith('data-'))?.value)===token&&window.CanvasUiKit?.visibleControl?.(n)===at);if(native?.matches(selector))anchor=at;}
   if(anchor){const ownerRoots=roots(e.context);if(ownerRoots.some(r=>r===document||r.contains(anchor))){let distance=0;for(let n=at;n&&n!==anchor;n=n.parentElement)distance++;if(distance<bestDistance){best={entry:e,anchor};bestDistance=distance;}}}
  }return best;
 }
 function resolve(id){const e=entries.get(id);if(!e)return {status:'binding-error',reasonKey:'help.targets.noEntry',reason:'Пояснение не связано с элементом интерфейса.'};const c=e.context;
  if(c==='shell'&&id==='shell.project'&&!binding().projectId)return {status:'optional-absent'};
  if(toolKinds[c]&&context()!==c)return {status:'unavailable',reasonKey:'help.targets.openTool',reason:'Откройте соответствующий инструмент текущего проекта.'};
  if(['ideas','code','architect'].includes(c)&&context()!==c&&!['ideas.mine','ideas.realization'].includes(id))return {status:'unavailable',reasonKey:'help.targets.openSpace',reason:'Откройте соответствующий инструмент или пространство текущего проекта.'};
  if(c==='realization'&&context()!=='realization')return {status:'unavailable',reasonKey:'help.targets.realization',reason:'Этот элемент находится в пространстве «Реализация» карты идей.'};
  const nodes=candidates(e);if(nodes.length===1)return {status:'ready',element:nodes[0]};
  if(nodes.length>1){const group=families.has(id)?commonGroup(nodes):null;if(group&&window.GuidedTour.clippedRect(group))return {status:'ready',element:group};return {status:'binding-error',reasonKey:'help.targets.multiple',reason:'Найдено несколько элементов. Выберите конкретный объект или роль.'};}
  const raw=candidates(e,{hidden:true});
  if(raw.length||toolKinds[c]||['architect','realization','center','reading','advisor','journal'].includes(c)||e.selector.includes('.node.selected')||e.selector.includes('data-cm-command'))return {status:'unavailable',reasonKey:'help.targets.conditional',reason:'Элемент появится при выборе нужного объекта, раздела или доступного режима. Обучение не создаёт его автоматически.'};
  return {status:'binding-error',reasonKey:'help.targets.notFound',reason:'Этот элемент не найден в текущем окне.'};
 }
 function override(node,attribute,value,cleanups){if(!node)return;const before=node.getAttribute(attribute);if(before===value)return;if(value===null)node.removeAttribute(attribute);else node.setAttribute(attribute,value);cleanups.push(()=>{if(!node.isConnected||node.getAttribute(attribute)!==value)return;if(before===null)node.removeAttribute(attribute);else node.setAttribute(attribute,before);});}
 function present(id){const e=entries.get(id),cleanups=[];if(!e)return ()=>{};
  let nodes=candidates(e,{hidden:true});const notHidden=nodes.filter(n=>!n.closest('[hidden]'));if(notHidden.length===1)nodes=notHidden;
  const node=nodes.length===1?nodes[0]:families.has(id)?commonGroup(nodes):null;if(!node)return ()=>{};
  for(let p=node.parentElement;p&&p!==document.body;p=p.parentElement){
   if(p.tagName==='DETAILS'&&!p.open)override(p,'data-help-expanded','',cleanups);
   if(p.hasAttribute('hidden')&&p.matches('[data-sidebar-page],.sidebar-page,.implementation-sidebar-search,.code-map-section-body,.interface-settings-panel,[data-advisor-voice-page],#advisorVoiceSettings')){
    if(p.matches('.interface-settings-panel,[data-advisor-voice-page]'))for(const sibling of p.parentElement.children)if(sibling!==p&&sibling.matches('.interface-settings-panel,[data-advisor-voice-page]')&&!sibling.hidden)override(sibling,'hidden','',cleanups);
    override(p,'hidden',null,cleanups);
   }
   if(p.matches('#advisorVoiceSettings:not([open])'))override(p,'open','',cleanups);
   if(p.matches('.canvas-ui-menu'))cleanups.push(window.CanvasUiKit?.presentMenu?.(p)||(()=>{}));
  }
  const menu=node.closest('.toolbar-menu');if(menu&&!menu.open)override(menu,'data-help-expanded','',cleanups);
  // Reveal a control below the fold in its own existing sidebar/dialog scroller.
  // Never pan the canvas, move a capsule, or scroll the document for teaching.
  if(node.closest('#leftSidebar,#inspector,#interfaceSettingsModal,#advisorCabinet,dialog[open]'))for(let p=node.parentElement;p&&p!==document.body;p=p.parentElement){
   const style=getComputedStyle(p);if(!/auto|scroll/.test(style.overflowY)||p.scrollHeight<=p.clientHeight)continue;
   const r=node.getBoundingClientRect(),b=p.getBoundingClientRect(),before=p.scrollTop;if(!r.height)continue;
   if(r.top<b.top)p.scrollTop-=b.top-r.top+6;else if(r.bottom>b.bottom)p.scrollTop+=r.bottom-b.bottom+6;
   const after=p.scrollTop;if(after!==before)cleanups.push(()=>{if(p.isConnected&&p.scrollTop===after)p.scrollTop=before;});
  }
  return ()=>{for(const clean of cleanups.reverse())clean();};
 }
 function resolveLesson(lesson){if(lesson.context==='center'&&!document.documentElement.classList.contains('cc-window'))return {status:'unavailable',reasonKey:'help.targets.center',reason:'Этот раздел находится в отдельном окне Центра управления. Откройте его кнопкой ниже.'};if(lesson.context==='journal'&&!document.querySelector('.journal-app'))return {status:'unavailable',reasonKey:'help.targets.journal',reason:'Этот раздел находится в отдельном окне журнала. Откройте его кнопкой ниже.'};return resolve(lesson.entryIds[0]);}
 function identity(c,node,entryId){const ids=[];for(let n=node;n&&n!==document.body;n=n.parentElement)for(const key of ['data-id','data-capsule-id','data-project-capsule-task','data-project-sheet','data-task-id','data-workflow-settings-task','data-testing-task','data-content-task','data-ud-task','data-check-session-card','data-logging-operation','data-autotests-run-id'])if(n.hasAttribute(key))ids.push([key,n.getAttribute(key)]);if(entryId?.endsWith('.surface'))return JSON.stringify(ids);const mode={workflow:window.ProjectWorkspaceMode,checks:window.ProjectWorkspaceMode,testing:window.ExperimentalTestingMode,cleanup:window.ProjectCleanupMode,logging:window.ProjectLoggingMode,content:window.ProjectContentMode,design:window.UiDesignMode,autotests:window.ProjectAutotestsMode,architect:window.IdeaArchitectUI};const view=mode[c]?.capture?.()||mode[c]?.sessionState?.()||{};return JSON.stringify([ids,...['taskId','selectedTaskId','sessionId','operationId','runId','workspaceId','technicalWorkspaceId'].map(key=>view[key]??null)]);}
 window.CanvasHelpTargets=Object.freeze({entries,binding,context,activeContext,roots,forNode,resolve,present,resolveLesson,toolKinds,identity});
})();
