"use strict";

(()=>{
  const locale=window.CanvasAuxiliaryLocale,params=new URLSearchParams(location.search),reason=params.get("reason"),exitCode=params.get("exitCode")||"—",repeated=params.get("repeated")==="1";
  if(reason)document.getElementById("reason").textContent=reason;else locale.bind(document.getElementById("reason"),'aux.recovery.unknown');
  document.getElementById("exitCode").textContent=exitCode;
  document.getElementById("repeatNote").hidden=!repeated;
  const status=document.getElementById("status"),setStatus=key=>locale.bind(status,'aux.recovery.'+key),setBusy=key=>{setStatus(key);document.querySelectorAll("button").forEach(button=>button.disabled=true);};
  document.getElementById("reopen").addEventListener("click",async()=>{setBusy('opening');await window.desktopAPI.rendererRecoveryAction("reopen");});
  document.getElementById("safe").addEventListener("click",async()=>{setBusy('openingSafe');await window.desktopAPI.rendererRecoveryAction("safe-mode");});
  document.getElementById("support").addEventListener("click",async()=>{try{setStatus('preparing');const result=await window.desktopAPI.release.exportSupport();setStatus(result?.canceled?'cancelled':'saved');}catch(_){setStatus('failed');}});
})();
