(function(){
 'use strict';
 const i18n=window.CanvasI18n;if(!i18n)return;
 // Explicit application-owned selectors only. Never infer keys from text or
 // walk project documents, chats, editor values or user-created capsules.
 const text={
  '#ideaMapView .adaptive-label':'app.ideaMap','#codeMapView .adaptive-label':'app.codeMap',
  '#ideaArchitectView .adaptive-label':'app.ideaDevelopment','#projectWorkflowView .adaptive-label':'app.implementation',
  '#projectChecksView .adaptive-label':'app.projectCheck','#experimentalTestingView .adaptive-label':'app.testing',
  '#projectCleanupView .adaptive-label':'app.cleanup','#projectLoggingView .adaptive-label':'app.logging',
  '#projectContentView .adaptive-label':'app.content','#uiDesignView .adaptive-label':'app.uiDesign',
  '#projectAutotestsView .adaptive-label':'app.autotests','#leftSidebarElementsTab':'app.myIdeas',
  '#leftSidebarImplementationTab':'maps.realization.title','#ideaSpaceIdeas':'app.myIdeas',
  '#ideaSpaceImplementation':'maps.realization.title','#interfaceSettingsTitle':'settings.title',
  '#interfaceSettingsTabInterface':'settings.interface','#interfaceSettingsTabAppearance':'settings.appearance',
  '#interfaceSettingsTabConnections':'settings.connections','#interfaceSettingsTabVoice':'settings.voice',
  '#cancelInterfaceSettings':'action.cancel','#saveInterfaceSettings':'action.save',
  '#resetInterfaceSettings':'settings.restoreDefaults','#interfaceLocaleLabel':'locale.label',
  '#interfaceLocaleHelp':'settings.languageHelp',
  '#workspaceControlCenterButton .global-action-label':'app.controlCenter',
  '#advisorOpen .global-action-label':'app.assistant','.file-menu summary .adaptive-label':'shell.file',
  '#openProject':'shell.openProject','#exportProject':'shell.exportProject','#collectProjectDocuments':'shell.collectDocuments',
  '#downloadJson':'shell.exportJson','#saveProject .adaptive-label':'action.save',
  '#codexProjectRules .adaptive-label':'shell.projectRules','#openJournal':'shell.journal',
  '#openCanvasTrash':'shell.trash','#resetLayout':'shell.clearCanvas','#leftSidebarCodexTab':'shell.codexLeft',
  '#ideaAutoLayout span:not(.idea-layout-glyph)':'shell.removeOverlaps','#addCustom':'ideas.customCapsule',
  '.canvas-gesture-hint':'shell.gestures','.drop-hint':'shell.dropHint','#ideaSpaceRetry':'action.retry',
  '#appCloseRetry':'shell.close.retry','#appCloseDiscard':'shell.close.force'
 };
 for(const [selector,key]of Object.entries(text)){const element=document.querySelector(selector);if(element)i18n.bind(element,key);}
 for(const id of ['leftSidebarElementsTab','leftSidebarImplementationTab']){
  i18n.bind(document.getElementById(id),text['#'+id],{attribute:'title'});
 }
 for(const [id,key]of [['interfaceScale','scale'],['interfaceTextSize','text'],['interfaceCodexResponseTextSize','chatText'],['interfaceCardTextSize','cardText'],['interfaceDensity','density'],['interfaceCodexPanelLayout','panel'],['interfaceAnimations','animations'],['interfaceCanvasGrid','grid'],['interfaceDetailedHoverHelp','hover']]){
  const field=document.getElementById(id)?.closest('label');if(!field)continue;i18n.bind(field.querySelector('strong'),`settings.${key}Label`);i18n.bind(field.querySelector('small'),`settings.${key}Help`);
 }
 for(const id of ['interfaceTextSize','interfaceCodexResponseTextSize','interfaceCardTextSize'])for(const [value,key]of [['small','small'],['normal','normalText'],['large','large'],['extra','extra']])i18n.bind(document.querySelector(`#${id} option[value="${value}"]`),`settings.${key}`);
 for(const [value,key]of [['compact','compact'],['normal','normalDensity'],['spacious','spacious']])i18n.bind(document.querySelector(`#interfaceDensity option[value="${value}"]`),`settings.${key}`);
 for(const [value,key]of [['center','panelBottom'],['left','panelLeft']])i18n.bind(document.querySelector(`#interfaceCodexPanelLayout option[value="${value}"]`),`settings.${key}`);
 for(const [selector,key]of [['.interface-settings-head-copy>p','settings.summary'],['#interfaceSettingsPreview>strong','settings.previewTitle'],['.interface-theme-intro h3','settings.themeTitle'],['.interface-theme-intro p','settings.themeHelp']])i18n.bind(document.querySelector(selector),key);
 i18n.bind(document.querySelector('.connections-settings-intro'),'connections.intro');
 i18n.bind(document.getElementById('implementationModelApprovalTitle'),'connections.analysisTitle');
 const permissionField=document.getElementById('implementationModelApproval')?.closest('label');if(permissionField){i18n.bind(permissionField.querySelector('strong'),'connections.allowProjectModel');i18n.bind(permissionField.querySelector('small'),'connections.codeDisclosure');}
 const modelLabel=document.getElementById('implementationModelApprovalModel')?.closest('label');if(modelLabel){const node=[...modelLabel.childNodes].find(n=>n.nodeType===3&&n.nodeValue.trim());if(node)i18n.bind(modelLabel,'settings.model',{textNode:node});}
 i18n.bind(document.getElementById('implementationModelApprovalModel'),'connections.analysisModel',{attribute:'aria-label'});
 for(const [id,namespace]of [['OpenAI','openai'],['OpenRouter','openrouter']]){
  const field=document.getElementById(`connection${id}Key`),card=field?.closest('.connection-card');if(!field||!card)continue;
  i18n.bind(field,`connections.${namespace}Key`,{attribute:'aria-label'});i18n.bind(card.querySelector('.sr-only'),`connections.${namespace}Key`);i18n.bind(card.querySelector(':scope>small'),`connections.${namespace}Help`);i18n.bind(document.getElementById(`connection${id}Delete`),'action.delete');
 }
 for(const [selector,key,attribute]of [['#resetInterfaceSettings','settings.resetTitle','title'],['#closeInterfaceSettings','action.close','title'],['#closeInterfaceSettings','settings.closeAccessible','aria-label'],['.interface-settings-tabs','settings.tabsAccessible','aria-label'],['#interfaceThemeGrid','settings.themeChoice','aria-label']])i18n.bind(document.querySelector(selector),key,{attribute});
 for(const id of ['ideaMapView','codeMapView','ideaArchitectView','projectWorkflowView','projectChecksView','uiDesignView','experimentalTestingView','projectCleanupView','projectLoggingView','projectContentView','projectAutotestsView']){
  const key=text[`#${id} .adaptive-label`],element=document.getElementById(id);if(element){i18n.bind(element,key,{attribute:'title'});i18n.bind(element,key,{attribute:'aria-label'});}
 }
 for(const [selector,title,aria=title]of [
  ['.file-menu summary','shell.fileHelp'],['#saveProject','shell.saveProject'],['#exportProject','shell.exportProjectHelp'],['#collectProjectDocuments','shell.collectHelp'],
  ['#workspaceControlCenterButton','app.controlCenter'],['#advisorOpen','shell.openAssistant'],['#codexLayoutBottom','shell.chatBottom','shell.showChatBottom'],['#codexLayoutLeft','shell.chatLeft','shell.showChatLeft'],
  ['#codexProjectRules','shell.rulesHelp'],
  ['#openInterfaceSettings','shell.interfaceSettings','shell.openInterfaceSettings'],['#guidedTourHelp','shell.currentTutorial','shell.openTutorial'],
  ['.toolbar-menu.more summary','shell.more'],['#openJournal','shell.journalHelp'],['.canvas-map-actions summary','shell.layoutActions'],['#ideaAutoLayout','shell.overlapsHelp'],
  ['#experimentalTestingView','shell.testingHelp','app.testing'],['#projectCleanupView','shell.cleanupHelp','app.cleanup'],['#projectLoggingView','shell.loggingHelp','app.logging'],['#projectContentView','shell.contentHelp','app.content'],['#projectAutotestsView','shell.autotestsHelp','app.autotests']
 ]){const element=document.querySelector(selector);i18n.bind(element,title,{attribute:'title'});i18n.bind(element,aria,{attribute:'aria-label'});}
 for(const [id,key,attributes]of [
  ['workspaceProjectsButton','shell.projectsButton',['title']],
  ['ideaSpaceSwitch','shell.ideaSpace',['aria-label']],
  ['ideaSpaceIdeas','app.myIdeas',['title','aria-label']],
  ['ideaSpaceImplementation','maps.realization.title',['title','aria-label']],
  ['codexChatHeightControls','chat.height',['aria-label']],
  ['codexChatHeightMax','chat.maximizeHeight',['title','aria-label']],
  ['codexChatHeightRestore','chat.restoreHeight',['title','aria-label']],
  ['codexChatScrollToEnd','chat.scrollToEnd',['title','aria-label']],
  ['codexChatInput','chat.codexMessage',['aria-label']],
  ['codexChatAttach','chat.attachFiles',['title','aria-label']],
  ['codexHeaderHistory','chat.list',['title']],
  ['codexCurrentTitle','chat.current',['title']],
  ['codexHeaderNew','chat.newIndependent',['title']]
 ])for(const attribute of attributes)i18n.bind(document.getElementById(id),key,{attribute});
 for(const [selector,key]of [['#advisorCapsule','shell.globalAssistant'],['.workspace-view-switch','shell.viewModes'],['.workspace-map-group','shell.maps'],['.workspace-function-group','shell.tools'],['.codex-layout-switch','shell.chatLayout'],['#leftSidebar .sidebar-tabs','shell.leftPanel']])i18n.bind(document.querySelector(selector),key,{attribute:'aria-label'});
 for(const [id,key]of [['importJson','shell.importJson'],['loadJsonCapsule','shell.loadCapsule']]){const label=document.getElementById(id)?.closest('label'),node=label&&[...label.childNodes].find(n=>n.nodeType===3&&n.nodeValue.trim());if(node)i18n.bind(label,key,{textNode:node});}
 for(const selector of ['#leftDivider','#rightDivider'])i18n.bind(document.querySelector(selector),'shell.resizePanel',{attribute:'title'});
 for (const selector of ['#workspaceGlobalBar', '#workspaceProjectSlots']) {
  i18n.bind(document.querySelector(selector), 'shell.openProjects', {attribute:'aria-label'});
 }
 i18n.bind(document.querySelector('.window-controls'), 'shell.windowControls', {attribute:'aria-label'});
 i18n.bind(document.getElementById('appCloseDialog'), 'shell.close.title', {attribute:'aria-label'});
 for (const [id, key] of [['windowMinimize','shell.windowMinimize'], ['windowClose','action.close']]) {
  i18n.bind(document.getElementById(id), key, {attribute:'title'});
  i18n.bind(document.getElementById(id), 'shell.' + id + 'Accessible', {attribute:'aria-label'});
 }
 const bindMaximize = () => {
  const button = document.getElementById('windowMaximize');
  const key = button.dataset.maximized === 'true' ? 'shell.windowRestore' : 'shell.windowMaximize';
  i18n.bind(button, key, {attribute:'title'});
  i18n.bind(button, key + 'Accessible', {attribute:'aria-label'});
 };
 bindMaximize();
 window.addEventListener('vsc-window-state-changed', bindMaximize);
 const stateChrome=()=>{
  for(const [id,side]of [['toggleLeft','Left'],['toggleRight','Right']]){const button=document.getElementById(id),collapsed=document.getElementById('app')?.classList.contains(side.toLowerCase()+'-collapsed')||document.querySelector('.app')?.classList.contains(side.toLowerCase()+'-collapsed');if(button){i18n.bind(button,'shell.'+(collapsed?'expand':'collapse')+side,{attribute:'title'});i18n.bind(button,'shell.'+(collapsed?'expand':'collapse')+side,{attribute:'aria-label'});}}
  const group=document.getElementById('groupTextToggle');if(group){const key='shell.'+(group.getAttribute('aria-pressed')==='true'?'show':'hide')+'GroupText';i18n.bind(group,key,{attribute:'title'});i18n.bind(group,key,{attribute:'aria-label'});}
 };
 stateChrome();window.addEventListener('canvas:side-panels-resized',stateChrome);window.addEventListener('canvas:group-text-changed',stateChrome);i18n.subscribe(stateChrome);
 for(const option of document.querySelectorAll('#interfaceLocale option'))i18n.bind(option,'locale.'+option.value);
 const updateLocaleStatus=()=>{const {requested,applied}=i18n.getState(),node=document.getElementById('interfaceLocaleStatus');if(!node)return;const fallback=requested&&applied&&requested.locale!==applied.locale;node.hidden=!fallback;node.textContent=fallback?i18n.t('settings.localeFallback',{locale:requested.locale}):'';};updateLocaleStatus();i18n.subscribe(updateLocaleStatus);
 const paintGeneratedLabels=()=>{
  if(!i18n.getState().applied)return;
  for(const key of ["chatStopped", "chatFailed", "codeInspector", "dropInside", "optionalInput", "codexCommentary", "canvasActivity", "reasoningSummary", "completeDocument", "insideIdea"]){
   document.documentElement.style.setProperty('--vsc-label-'+key,JSON.stringify(i18n.t('shell.generated.'+key)));
  }
 };
 paintGeneratedLabels();
 i18n.subscribe(paintGeneratedLabels);
 i18n.subscribe(()=>window.TopNavigation?.schedule?.());
})();
