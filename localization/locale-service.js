'use strict';
const {randomUUID}=require('node:crypto');
const {validateSave,localeError}=require('./locale-contract');
class LocaleService{
 constructor({store,catalogs,epoch=randomUUID(),onListenerError=()=>{}}){
  this.store=store;this.catalogs=catalogs;this.epoch=epoch;this.listeners=new Set();this.queue=Promise.resolve();this.onListenerError=onListenerError;
  this.preference=store.load();try{this.catalogs.load('ru');}catch(error){this.catalogFailure=error.code||'LOCALE_CATALOG_INVALID';}
  try{this.catalogs.load(this.preference.interfaceLocale);}catch(error){this.catalogFailure=error.code||'LOCALE_CATALOG_INVALID';}
 }
 snapshot(){return Object.freeze({serviceEpoch:this.epoch,locale:this.preference.interfaceLocale,revision:this.preference.revision,catalogVersion:this.catalogs.manifest.catalogVersion,...(this.store.diagnostic?{preferenceDiagnostic:this.store.diagnostic.code}:{}),...(this.catalogFailure?{catalogDiagnostic:this.catalogFailure}:{})});}
 bundle(){const state=this.snapshot();try{return {state,catalog:this.catalogs.load(state.locale)};}catch(error){return {state,appliedLocale:'ru',catalogDiagnostic:error.code||'LOCALE_CATALOG_INVALID',catalog:this.catalogs.load('ru')};}}
 subscribe(listener){this.listeners.add(listener);return ()=>this.listeners.delete(listener);}
 save(input){
  let request;try{request=validateSave(input);}catch(error){return Promise.reject(error);}
  const work=this.queue.then(async()=>{
   if(request.expectedEpoch!==this.epoch)throw localeError('LOCALE_STALE','Locale service changed; reload its state.');
   if(request.expectedRevision!==this.preference.revision)throw localeError('LOCALE_STALE','Locale preference changed; reload its state.');
   this.catalogs.load(request.locale);
   if(request.locale===this.preference.interfaceLocale)return this.snapshot();
   const next={schemaVersion:1,interfaceLocale:request.locale,revision:this.preference.revision+1,updatedAt:this.store.clock()};
   await this.store.write(next);this.preference=next;this.catalogFailure=null;
   const state=this.snapshot();for(const listener of [...this.listeners]){try{listener(state);}catch(error){this.onListenerError(error);}}
   return state;
  });this.queue=work.catch(()=>{});return work;
 }
}
module.exports={LocaleService};
