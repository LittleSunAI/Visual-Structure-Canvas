(function(){
 'use strict';const i18n=window.CanvasI18n;
 const bind=(element,part,args={},attribute)=>i18n?.bind(element,'ideas.'+part,{args,...(attribute?{attribute}:{})});
 window.CanvasIdeaInspectorLocale=Object.freeze({bind});
 if(!i18n)return;
 for(const [selector,part]of [['#ideaInspectorDetailsTab','detailsTab'],['#ideaInspectorSearchTab','searchTab']]){const element=document.querySelector(selector),node=element&&[...element.childNodes].find(n=>n.nodeType===3&&n.nodeValue.trim());if(node)i18n.bind(element,'ideas.'+part,{textNode:node});}
 for(const [selector,part,attribute]of [['#ideaInspectorTabs','panelAccessible','aria-label'],['#paletteSearch','searchPlaceholder','placeholder'],['#paletteSearch','searchAccessible','aria-label'],['#clearCanvasSearch','clearSearch','title'],['#clearCanvasSearch','clearSearch','aria-label']])bind(document.querySelector(selector),part,{},attribute);
})();
