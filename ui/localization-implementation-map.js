(function(){
 'use strict';const i18n=window.CanvasI18n;
 function bind(element,part,args={},attribute){return i18n?.bind(element,'im.'+part,{args,...(attribute?{attribute}:{})})||(()=>{});}
 function label(control,part){const element=control?.closest('label'),node=element&&[...element.childNodes].find(n=>n.nodeType===3&&n.nodeValue.trim());if(node)i18n?.bind(element,'im.'+part,{textNode:node});}
 function caption(selector,part){const element=document.querySelector(selector);if(!element)return;const node=[...element.childNodes].find(n=>n.nodeType===3&&n.nodeValue.trim());if(node)i18n?.bind(element,'im.'+part,{textNode:node});}
 const byId=id=>document.getElementById(id);
 const api={bind,label,t:(part,args={})=>i18n?.t('im.'+part,args),active:()=>Boolean(i18n?.getState().applied)};
 window.CanvasImplementationLocale=Object.freeze(api);
 if(!i18n)return;
 for(const [id,part]of [['implementationUpdatePause','pause'],['implementationUpdateCancel','stop'],['implementationUpdateStart','start'],['implementationResume','resume'],['implementationArrangeButton','arrange'],['implementationRebuild','rebuild']])bind(byId(id),part);
 for(const [id,part]of [['implementationUpdateMode','what'],['implementationUpdateScope','scope'],['implementationDepth','depth'],['implementationAttemptsOutline','checkOutline'],['implementationAttemptsChapters','checkChapters'],['implementationAuditTechnical','auditTechnical'],['implementationAttemptsTechnical','attemptsTechnical'],['implementationAuditEditorial','auditEditorial'],['implementationAttemptsEditorial','attemptsEditorial'],['implementationStateFilter','state'],['implementationDomainFilter','scope']])label(byId(id),part);
 for(const [selector,part]of [['[data-implementation-left-group="update"]>summary','update'],['#implementationModelChecks>summary','models'],['[data-implementation-left-group="search"]>summary','searchFilters'],['[data-implementation-left-group="layout"]>summary','layout'],['[data-implementation-left-group="advanced"]>summary','advanced']])caption(selector,part);
 for(const [id,values]of [['implementationUpdateMode',{ 'full-update':'full','add-missing':'missing'}],['implementationUpdateScope',{all:'all'}],['implementationDepth',{deep:'deep',quick:'quick'}],['implementationStateFilter',{all:'all',new:'newPlural',old:'oldPlural'}]])for(const [value,part]of Object.entries(values))bind(byId(id)?.querySelector('option[value="'+value+'"]'),part);
 for(const [value,part]of [['domains','byDomains'],['dependencies','byDependencies'],['compact','compact']])bind(document.querySelector('[data-implementation-layout="'+value+'"]'),part);
 for(const [value,part]of [['details','details'],['search','searchTab'],['update','update']])bind(document.querySelector('[data-implementation-tab="'+value+'"]'),part);
 for(const [id,part]of [['implementationLeftPanel','tools'],['implementationInspectorPanel','detailsAccessible'],['implementationInspectorTabs','tabsAccessible'],['implementationSearchQuery','searchAccessible']])bind(byId(id),part,{},'aria-label');
 bind(byId('implementationSearchQuery'),'search',{},'placeholder');bind(document.querySelector('[data-implementation-left-group="advanced"] small'),'rebuildHint');
 bind(byId('implementationUpdateModeHint'),'fullHint');
})();
