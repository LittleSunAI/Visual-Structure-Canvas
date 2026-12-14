(function(root){
 'use strict';
 const api=root.desktopAPI?.localization||root.canvasLocale,locales=['ru','en'];
 let requested=null,applied=null,catalog=Object.freeze({}),generation=0,disposed=false,bindingWrites=0,inFlight=null,pruneScheduled=false;
 const listeners=new Set(),bindings=new Set(),bindingOwners=new WeakMap();let removeChanged=()=>{};
 function valid(snapshot){return snapshot&&locales.includes(snapshot.locale)&&typeof snapshot.serviceEpoch==='string'&&Number.isSafeInteger(snapshot.revision)&&snapshot.revision>=0&&typeof snapshot.catalogVersion==='string';}
 function identity(a,b){return a&&b&&a.serviceEpoch===b.serviceEpoch&&a.revision===b.revision&&a.catalogVersion===b.catalogVersion&&a.locale===b.locale;}
 function t(key,args={}){
  const text=catalog[key];if(typeof text!=='string')throw new Error('Unknown localization key: '+key);
  return text.replace(/\{([A-Za-z][\w]*|p\d+)\}/g,(_whole,name)=>{if(!Object.prototype.hasOwnProperty.call(args,name))throw new Error('Missing localization parameter: '+name);return String(args[name]);});
 }
 function paint(binding){
  const element=binding.element;if(!element)return;
  const value=t(binding.key,typeof binding.args==='function'?binding.args():binding.args||{});
  if(binding.attribute)element.setAttribute(binding.attribute,value);else if(binding.textNodeOnly){if(binding.node)binding.node.nodeValue=value;}else element.textContent=value;
 }
 function bind(element,key,{attribute=null,args={},textNode=null,marker=null,markerOwner=null}={}){
  if(!element)return ()=>{};
  // Canvas controls retain their native button and raster icon. Their visible
  // caption is owned by the component's explicit label slot.
  if(!attribute&&!textNode&&element.matches?.('button.canvas-ui-control'))element=element.querySelector(':scope > .canvas-ui-label')||element;
  if(attribute&&!['title','aria-label','aria-description','placeholder','data-placeholder','alt'].includes(attribute))throw new Error('Unsafe localized attribute');
  const ref=new WeakRef(element),nodeRef=textNode?new WeakRef(textNode):null;
  // Owners may render many transient cards before the next language switch.
  // Bound metadata must not accumulate for that entire interval. Amortize the
  // sweep instead of observing the page or scanning every node on every bind.
  if(++bindingWrites%256===0&&!pruneScheduled){
   pruneScheduled=true;
   // Let a component finish attaching the fragment whose labels it is binding.
   Promise.resolve().then(()=>{
    pruneScheduled=false;
    for(const old of bindings)if(!current(old))bindings.delete(old);
   });
  }
  const channel=attribute||textNode||'textContent';let owner=bindingOwners.get(element);if(!owner){owner=new Map();bindingOwners.set(element,owner);}const previous=owner.get(channel);if(previous)bindings.delete(previous);
  const markerRef=markerOwner?new WeakRef(markerOwner):null;
  const binding={get element(){return ref.deref();},key,attribute,args,marker,markerRef,textNodeOnly:Boolean(textNode),get node(){return nodeRef?.deref();}};owner.set(channel,binding);bindings.add(binding);if(applied)paint(binding);return ()=>{bindings.delete(binding);if(owner.get(channel)===binding)owner.delete(channel);};
 }
 function retargetTextBinding(source,target){
  if(!source||!target||source===target)return false;const owner=bindingOwners.get(source),previous=owner?.get('textContent');if(!previous)return false;
  bindings.delete(previous);owner.delete('textContent');
  if(!ownsMarker(previous))return false;
  bind(target,previous.key,{args:previous.args,marker:previous.marker,markerOwner:previous.markerRef?.deref()});return true;
 }
 function ownsMarker(binding){return !binding.marker||binding.markerRef?.deref()?.getAttribute(binding.marker)===binding.key;}
 function current(binding){
  const element=binding.element;
  return Boolean(element&&element.isConnected!==false&&ownsMarker(binding));
 }
 function bindMarker(element,marker,attribute=null){
  const key=element.getAttribute(marker);
  if(!/^[\w.-]+$/.test(key)||typeof catalog[key]!=='string')throw new Error('Unknown marked localization key');
  const target=!attribute&&element.matches?.('button.canvas-ui-control')?element.querySelector(':scope > .canvas-ui-label')||element:element;
  const previous=bindingOwners.get(target)?.get(attribute||'textContent');
  if(previous?.key===key&&previous.marker===marker&&previous.markerRef?.deref()===element&&bindings.has(previous))paint(previous);
  else bind(target,key,{attribute,marker,markerOwner:element});
 }
 function bindMarked(container){
  if(!applied||!container?.querySelectorAll)return;
  for(const [marker,attribute]of [['data-i18n-key',null],['data-i18n-title','title'],['data-i18n-aria-label','aria-label'],['data-i18n-description','aria-description'],['data-i18n-placeholder','placeholder']]){
   const targets=[...(container.hasAttribute?.(marker)?[container]:[]),...container.querySelectorAll('['+marker+']')];
   for(const element of targets)bindMarker(element,marker,attribute);
  }
 }
 function commit(bundle){
  if(!valid(bundle?.state)||!bundle.catalog||Array.isArray(bundle.catalog)||Object.values(bundle.catalog).some(v=>typeof v!=='string'))throw new Error('Invalid locale bundle');
  const desired={...bundle.state};
  if(bundle.appliedLocale!==undefined&&!locales.includes(bundle.appliedLocale))throw new Error('Invalid fallback locale');
  const next={...desired,locale:bundle.appliedLocale||desired.locale,...(bundle.catalogDiagnostic?{catalogDiagnostic:bundle.catalogDiagnostic}:{})};if(identity(applied,next)&&identity(requested,desired))return;
  // Validate every active key before changing visible text. No innerHTML,
  // user-content traversal, scene redraw or control value changes.
  for(const binding of bindings){
   if(!current(binding)){bindings.delete(binding);continue;}
   if(typeof bundle.catalog[binding.key]!=='string')throw new Error('Missing bound locale key');
  }
  catalog=Object.freeze({...bundle.catalog});requested=desired;applied=next;
  if(root.document)root.document.documentElement.lang=next.locale;
  for(const binding of [...bindings]){if(!current(binding)){bindings.delete(binding);continue;}paint(binding);}
  for(const listener of [...listeners]){try{listener({...applied});}catch(error){root.console?.error?.('Localization owner update failed',error);}}
  root.dispatchEvent?.(new root.CustomEvent('localization:applied',{detail:{...applied}}));
 }
 async function synchronize(snapshot){
  if(disposed)return;
  if(snapshot&&!valid(snapshot))return;
  if(snapshot&&requested?.serviceEpoch===snapshot.serviceEpoch&&snapshot.revision<requested.revision)return;
  if(snapshot&&identity(applied,snapshot))return;
  // The broadcast can arrive before or after the response to savePreference.
  // Await the same work so neither caller observes a half-applied locale.
  if(snapshot&&identity(inFlight?.snapshot,snapshot))return inFlight.promise;
  if(snapshot)requested={...snapshot};const token=++generation;
  const promise=(async()=>{
   try{
    const bundle=await api.getBundle();if(disposed||token!==generation)return;
    if(requested&&bundle.state.serviceEpoch===requested.serviceEpoch&&bundle.state.revision<requested.revision)return;
    commit(bundle);
   }catch(error){
    if(disposed||token!==generation)return;
    if(!requested&&api.getState){try{const current=await api.getState();if(token===generation&&valid(current))requested={...current};}catch(_){}}
    if(disposed||token!==generation)return;
    root.dispatchEvent?.(new root.CustomEvent('localization:error',{detail:{code:error.code||'LOCALE_APPLY_FAILED'}}));throw error;
   }
  })();
  inFlight={snapshot,promise};
  try{return await promise;}finally{if(inFlight?.promise===promise)inFlight=null;}
 }
 // Subscribe before the first authoritative read, including on renderer reload.
 if(api){removeChanged=api.onChanged(state=>{void synchronize(state).catch(()=>{});});if(api.initialBundle?.ok){commit(api.initialBundle);} }
 async function synchronizeStartup(){
  if(!applied||typeof api.getState!=='function')return synchronize();
  let latest;
  try{latest=await api.getState();}catch{return synchronize();}
  if(disposed)return;
  if(!valid(latest))return synchronize();
  // A notification received during this small read may already own a newer load.
  const target=requested?.serviceEpoch===latest.serviceEpoch&&requested.revision>latest.revision
   ?requested:latest;
  return synchronize(target);
 }
 const ready=api?synchronizeStartup():Promise.resolve();ready.catch(()=>{});
 const formatNumber=(value,options)=>new Intl.NumberFormat(applied?.locale||'ru',options).format(value);
 const formatDate=(value,options)=>new Intl.DateTimeFormat(applied?.locale||'ru',options).format(value);
 const pluralCategory=value=>new Intl.PluralRules(applied?.locale||'ru').select(value);
 root.CanvasI18n=Object.freeze({t,bind,bindMarked,retargetTextBinding,formatNumber,formatDate,pluralCategory,ready,getState:()=>({requested:requested&&{...requested},applied:applied&&{...applied}}),subscribe:listener=>{listeners.add(listener);return ()=>listeners.delete(listener);},savePreference:async(locale,expected=applied)=>{
  if(!api||!valid(expected))throw new Error('Locale service unavailable');
  const state=await api.savePreference({locale,expectedEpoch:expected.serviceEpoch,expectedRevision:expected.revision});await synchronize(state);return state;
 },dispose:()=>{disposed=true;generation++;removeChanged();bindings.clear();listeners.clear();}});
 root.addEventListener?.('unload',()=>root.CanvasI18n.dispose(),{once:true});
})(typeof window==='object'?window:globalThis);
