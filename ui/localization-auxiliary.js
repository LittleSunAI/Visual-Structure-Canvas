(function(){
 'use strict';
 const i18n=window.CanvasI18n,source=window.CanvasAuxiliarySource;
 const t=(key,args={})=>i18n?.getState().applied?i18n.t(key,args):source[key].replace(/\{(\w+)\}/g,(_,name)=>String(args[name]));
 const bindCaption=(element,key,args={})=>{
  if(!i18n?.getState().applied)element.textContent=t(key,typeof args==='function'?args():args);
  return i18n?.bind(element,key,{args})||(()=>{});
 };
 function bindMarked(root=document){
  for(const element of root.querySelectorAll('[data-aux-key]')){
   const args=element.dataset.auxArgs?JSON.parse(element.dataset.auxArgs):{};
   const numericNames=element.dataset.auxNumberArgs?.split(' ')||[];
   const parameters=numericNames.length?()=>formatArgs(args,numericNames):args;
   bindCaption(element,element.dataset.auxKey,parameters);
  }
  for(const [marker,attribute]of [['data-aux-title','title'],['data-aux-aria','aria-label'],['data-aux-placeholder','placeholder']])for(const element of root.querySelectorAll('['+marker+']')){
   const key=element.getAttribute(marker);if(!i18n?.getState().applied)element.setAttribute(attribute,t(key));i18n?.bind(element,key,{attribute});
  }
 }
 function formatArgs(args,numericNames){
  const formatted={...args};
  for(const name of numericNames){
   formatted[name]=i18n?i18n.formatNumber(args[name]):new Intl.NumberFormat('ru').format(args[name]);
  }
  return formatted;
 }
 window.CanvasAuxiliaryLocale=Object.freeze({t,bind:bindCaption,bindMarked,formatArgs});
 const file=location.pathname.split('/').at(-1),bind=(selector,key,attribute)=>{
  const element=document.querySelector(selector);if(!element)throw Error('Missing auxiliary localization target: '+file+' '+selector);
  if(attribute){if(!i18n?.getState().applied)element.setAttribute(attribute,t(key));i18n?.bind(element,key,{attribute});}else bindCaption(element,key);
 };
 if(file==='control-center.html'){
  bind('title','aux.center.title');bind('main','app.controlCenter','aria-label');
 }else if(file==='journal.html'){
  bind('title','aux.journal.title');
  for(const select of document.querySelectorAll('#level,#filterLevel'))for(const option of select.options){if(option.value)bindCaption(option,'journal.'+(select.id==='level'&&option.value==='error'?'onlyErrors':select.id==='filterLevel'&&option.value==='error'?'errors':select.id==='level'&&option.value==='diagnostic'?'fullDiagnostic':'level.'+option.value));}
  for(const option of document.querySelectorAll('#filterCategory option[value]'))if(option.value)bindCaption(option,'journal.category.'+option.value);
 }
 else if(file==='account-switch.html'){
  for(const [selector,key]of [['title','title'],['h1','title'],['header p','intro'],['.switch-setting strong','automatic'],['.switch-setting p','disabledHelp'],['#refresh','refresh'],['#switch','switch'],['#manager','manager'],['#stopBackground','stop'],['.foot p','foot'],['#status','loading']])bind(selector,'aux.accounts.'+key);
  bind('#close','action.close');
 }else if(file==='crash-recovery.html'){
  bind('title','aux.recovery.windowTitle');
  for(const [selector,key]of [['h1','title'],['#summary','summary'],['section div:first-child span','reason'],['section div:last-child span','exit'],['#repeatNote','repeated'],['#reopen','reopen'],['#safe','safe'],['#support','support']])bind(selector,'aux.recovery.'+key);
 }
 bindMarked();
})();
