(function(){
 'use strict';
 const i18n=window.CanvasI18n,content=window.CanvasHelpContent,specs=window.CanvasHelpLocaleBindings;if(!content||!specs)throw Error('Help localization data is missing');
 const installed=[];
 for(const spec of specs){const [domain,id,field,index]=spec.target;let object,property;if(domain==='messages'){object=content.messages;property=id;}else if(domain==='about'){object=content.about[id];property=field;}else {object=content[domain]?.find(value=>value.id===id);property=field;if(index!==undefined){object=object?.[field];property=index;}}
  if(!object||object[property]!==spec.source||Object.isFrozen(object))throw Error('Built-in help localization source changed: '+spec.key);
  Object.defineProperty(object,property,{enumerable:true,configurable:false,get:()=>i18n?.getState().applied?i18n.t(spec.key):spec.source});installed.push(spec.key);
 }
 window.CanvasHelpLocale=Object.freeze({footer:()=>i18n?.getState().applied?i18n.t('help.locale.footer'):content.footer,installedKeys:()=>[...installed]});
})();
