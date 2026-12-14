"use strict";

(()=>{
  const api=window.desktopAPI?.accountSwitch;
  const i18n=window.CanvasI18n,locale=window.CanvasAuxiliaryLocale,key=part=>'aux.accounts.'+part;
  const rotationPhases=new Set(['preparing','stopping','switching','starting','verifying','stabilizing','completed','failed']);
  const bind=(element,part,args={})=>locale.bind(element,key(part),args);
  const $=id=>document.getElementById(id);
  const status=$("status"),summary=$("summary"),accounts=$("accounts"),automaticSwitching=$("automaticSwitching");
  const refreshButton=$("refresh"),switchButton=$("switch"),stopBackgroundButton=$("stopBackground");
  const syncAccountsButton=$("syncAccounts")||(()=>{const button=document.createElement("button");button.id="syncAccounts";button.textContent="Обновить список";$("refresh")?.parentElement?.prepend(button);return button;})();
  let busy=false,selectedAccountId=null,lastState={automaticSwitchingEnabled:false,backgroundProcessCount:0};
  let statusBinding=()=>{};
  function knownStatus(part,args={}){statusBinding();statusBinding=bind(status,part,args);}
  function rawStatus(text){statusBinding();statusBinding=()=>{};status.textContent=text;}
  bind(syncAccountsButton,'sync');
  const esc=value=>String(value??"").replace(/[&<>"']/g,ch=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch]||ch));
  const date=value=>value?new Date(typeof value==="number"?value*1000:value).toLocaleString(i18n?.getState().applied?.locale||'ru'):locale.t(key('unknown'));
  function updateControls(){
    const enabled=Boolean(lastState.automaticSwitchingEnabled);
    automaticSwitching.checked=enabled;automaticSwitching.disabled=busy||Boolean(lastState.forceDisabled);
    syncAccountsButton.disabled=busy;refreshButton.disabled=busy;switchButton.disabled=busy;stopBackgroundButton.disabled=busy||lastState.backgroundProcessCount===0;
  }
  function render(state={}){
    lastState=state;
    const enabled=Boolean(state.automaticSwitchingEnabled),list=Array.isArray(state.accounts)?state.accounts:[];
    if(selectedAccountId&&!list.some(item=>String(item.id)===selectedAccountId))selectedAccountId=null;
    const backgroundCount=Number.isInteger(state.backgroundProcessCount)?state.backgroundProcessCount:null;
    if(!enabled)knownStatus(state.forceDisabled?'forceDisabled':backgroundCount>0?'disabledBrokers':'disabled',{count:backgroundCount});
    else if(['waiting-for-reset','waiting_for_reset'].includes(state.status))knownStatus('waiting',()=>({date:date(state.nextRefreshAt??state.rotation?.nextRefreshAt)}));
    else if(state.error)rawStatus(state.error);
    else knownStatus('background',()=>({
      status:rotationPhases.has(state.status)?locale.t(key('phase.'+state.status)):state.status||locale.t(key('ready'))
    }));
    status.className=`status${state.error?" error":""}`;
    summary.innerHTML='<div class="tile"><small></small><strong></strong></div><div class="tile"><small></small><strong></strong></div><div class="tile"><small></small><strong></strong></div>';
    const tiles=summary.querySelectorAll('.tile');for(const [index,part]of ['summaryAutomatic','brokers','threshold'].entries())bind(tiles[index].querySelector('small'),part);
    bind(tiles[0].querySelector('strong'),enabled?'enabledValue':'disabledValue');if(backgroundCount==null)bind(tiles[1].querySelector('strong'),'unknown');else tiles[1].querySelector('strong').textContent=String(backgroundCount);tiles[2].querySelector('strong').textContent=`${state.thresholdPercent??0}%`;
    accounts.innerHTML=list.length
      ?list.map(item=>`<article class="card${item.id===state.activeAccountId?" active":""}${String(item.id)===selectedAccountId?" selected":""}" data-account-id="${esc(item.id)}" tabindex="0" role="button" aria-pressed="${String(item.id)===selectedAccountId}"><div><div class="name">${esc(item.label)}</div><div class="meta">${esc(item.email||"")} · <span data-account-reset></span>${item.error?` · <span class="error">${esc(item.error)}</span>`:""}${String(item.id)===selectedAccountId?'<span class="selection"></span>':""}</div></div><div class="remaining ${Number(item.remaining)<=0?"bad":""}">${item.remaining==null?"—":`${Math.round(item.remaining*10)/10}%`}</div></article>`).join("")
      :"<div class='card' data-accounts-empty></div>";
    if(!list.length)bind(accounts.querySelector('[data-accounts-empty]'),'empty');
    for(const [index,card]of [...accounts.querySelectorAll('[data-account-id]')].entries()){const item=list[index];bind(card.querySelector('[data-account-reset]'),'reset',()=>({date:date(item.resetAt)}));if(card.querySelector('.selection'))bind(card.querySelector('.selection'),'selected');}
    updateControls();
  }
  async function run(fn,label){
    busy=true;updateControls();knownStatus(label);
    try{render(await fn());}
    catch(error){rawStatus(error?.message||String(error));status.className="status error";try{render(await api.state());}catch(_error){}}
    finally{busy=false;updateControls();}
  }
  if(!api){knownStatus('unavailable');status.className="status error";return;}
  $("close").onclick=()=>window.close();
  automaticSwitching.addEventListener("change",event=>{const checked=Boolean(event.currentTarget.checked);run(()=>api.setEnabled(checked),checked?'enabling':'disabling');});
  stopBackgroundButton.onclick=()=>run(()=>api.stopBackground(),'stopping');
  syncAccountsButton.onclick=()=>run(()=>api.syncAccounts(),'syncing');
  refreshButton.onclick=()=>run(()=>api.refresh(),'refreshing');
  switchButton.onclick=()=>run(async()=>{if(selectedAccountId)await api.switchTo(selectedAccountId);else await api.switchNow();selectedAccountId=null;return api.state();},selectedAccountId?'switchingSelected':'switching');
  $("manager").onclick=()=>api.openManager();
  accounts.addEventListener("click",event=>{const card=event.target.closest("[data-account-id]");if(!card)return;selectedAccountId=card.dataset.accountId;render(lastState);});
  accounts.addEventListener("keydown",event=>{if(event.key!=="Enter"&&event.key!==" ")return;const card=event.target.closest("[data-account-id]");if(!card)return;event.preventDefault();selectedAccountId=card.dataset.accountId;render(lastState);});
  api.subscribe(render);
  run(()=>api.state(),'loadingSettings');
})();
