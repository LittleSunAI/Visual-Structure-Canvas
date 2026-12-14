'use strict';
const native=require('./recovery-fallback-texts.json');
const {LOCALES}=require('./locale-contract');
const keys=['aux.recovery.fallbackTitle','aux.recovery.fallbackReason','aux.recovery.fallbackInstructions'];
const escape=text=>String(text).replace(/[&<>"']/gu,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));

function rendererRecoveryFallback({reason='unknown',service}={}){
  let locale='ru',texts=keys.map(key=>native[key][0]);
  try{
    const bundle=service?.bundle(),selected=bundle?.appliedLocale??bundle?.state?.locale;
    const translated=keys.map(key=>bundle?.catalog?.[key]);
    if(LOCALES.includes(selected)&&translated.every(text=>typeof text==='string'&&text.trim()&&text.length<1500)){
      locale=selected;texts=translated;
    }
  }catch{/* Emergency text remains available when the resource loader fails. */}
  const [title,label,instructions]=texts;
  const description=label.replace(/\{reason\}/gu,()=>String(reason||'unknown'));
  return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><title>${escape(title)}</title></head><body style="margin:0;background:#111827;color:#eef3ff;font:16px Segoe UI;display:grid;place-items:center;min-height:100vh"><main><h1>${escape(title)}</h1><p>${escape(description)}</p><p>${escape(instructions)}</p></main></body></html>`;
}
module.exports={rendererRecoveryFallback};
