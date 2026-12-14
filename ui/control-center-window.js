"use strict";
(() => {
  const desktop=window.desktopAPI,api=desktop.workspace;
  let catalog=[],nativeOpening=null;
  const controller=window.VscControlCenterSurface.create({root:document.getElementById("workspaceControlCenterSurface"),api:api.globalCenter,getCatalog:()=>catalog,onClose:()=>window.close(),openNative:async(target,{centerSessionId,view="task"})=>{
    if(nativeOpening)return nativeOpening;
    nativeOpening=(async()=>{const result=await api.globalCenter.navigate(centerSessionId,target,crypto.randomUUID(),view);
      if(result?.opened!==true)throw window.VscControlCenterSurface.nativeOpeningError();
      window.close();
    })();
    try{return await nativeOpening;}finally{nativeOpening=null;}
  }});
  controller.setVisible(true);
  async function refreshCatalog(){catalog=await api.catalog();await controller.refresh();}
  async function loadCatalog() {
    try {
      await refreshCatalog();
      return;
    } catch (error) {
      showCatalogFailure(error);
    }
  }
  function showCatalogFailure(error) {
    const overview = document.getElementById("workspaceCenterOverview");
    const container = document.createElement("section");
    const note = document.createElement("p"), retry = document.createElement("button");
    container.className = "cc-empty cc-window-catalog-failure";
    note.setAttribute("role","status");
    note.textContent = "Не удалось загрузить Центр управления.";
    note.title = String(error?.message || error);
    retry.type = "button";
    retry.textContent = "Повторить";
    retry.onclick = async () => {
      retry.disabled = true;
      try { await loadCatalog(); }
      finally { retry.disabled = false; }
    };
    container.append(note,retry);
    overview.replaceChildren(container);
    window.CanvasI18n?.bind(note,"cc.window.loadFailed");
    window.CanvasI18n?.bind(retry,"action.retry");
  }
  void loadCatalog();
  const unsubscribe=api.subscribe(()=>{void refreshCatalog().catch(()=>{});});
  window.addEventListener("keydown",event=>{if(event.key==="Escape"&&!event.defaultPrevented&&!window.CanvasHelpCenter?.tour.isActive()&&!document.querySelector('.canvas-help-center[open]')){event.preventDefault();window.close();}});
  window.addEventListener("beforeunload",()=>{unsubscribe?.();controller.destroy();},{once:true});
})();
