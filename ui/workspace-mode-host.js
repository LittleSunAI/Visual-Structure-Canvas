"use strict";

(()=>{
  if(window.WorkspaceModeHost)return;
  const app=document.getElementById("appShell"),workspaceBody=document.getElementById("workspaceBody"),viewport=document.getElementById("viewport"),leftHost=document.getElementById("leftSidebar"),rightHost=document.getElementById("inspector"),chatHost=document.getElementById("codexChatPanel");
  if(!app||!workspaceBody||!viewport||!leftHost||!rightHost||!chatHost)return;
  const make=(tag,className)=>{const node=document.createElement(tag);node.className=className;node.hidden=true;return node;};
  const roots={
    left:make("section","workspace-mode-slot workspace-mode-left-slot project-mode-left project-mode-surface"),
    right:make("section","workspace-mode-slot workspace-mode-right-slot project-mode-right project-mode-surface"),
    canvas:make("section","workspace-mode-slot workspace-mode-canvas-slot project-mode-canvas project-mode-surface"),
    chat:make("section","workspace-mode-slot workspace-mode-chat-slot project-mode-chat project-mode-surface")
  };
  leftHost.append(roots.left);rightHost.append(roots.right);viewport.append(roots.canvas);chatHost.append(roots.chat);
  const nativeChatLabel=chatHost.getAttribute("aria-label")||"Чат Codex";
  const baseLayers=[document.getElementById("canvas"),document.getElementById("implementationCanvasLayer")].filter(Boolean);
  function setBaseSceneHidden(hidden){
    if(hidden)app.classList.add("workspace-own-scene");
    else app.classList.remove("workspace-own-scene");
    for(const layer of baseLayers)layer.inert=hidden;
  }
  let activeOwner=null;
  // Keep the underlying read registered until it really settles. A renderer
  // timeout must not allow an immediate retry to start a second filesystem
  // walk against the same screen binding.
  const pendingReads = new Map();
  const cancelledRead = () => Object.assign(new Error("Экран уже сменился."), {code:"WORKSPACE_READ_CANCELLED"});
  const timeoutRead = () => Object.assign(new Error("Данные ещё не загрузились. Можно перейти в другой раздел или повторить чтение."), {code:"WORKSPACE_READ_TIMEOUT"});
  function waitFor(entry,timeoutMs,{allowRetired=false}={}){
    if(entry.retired&&!allowRetired)return Promise.reject(cancelledRead());
    return new Promise((resolve,reject)=>{
      let settled=false;
      const finish=(callback,value)=>{if(settled)return;settled=true;clearTimeout(timer);entry.waiters.delete(waiter);callback(value);};
      const waiter={reject:value=>finish(reject,value)};
      const timer=setTimeout(()=>finish(reject,timeoutRead()),timeoutMs);
      entry.waiters.add(waiter);
      entry.physical.then(value=>finish(resolve,value),error=>finish(reject,error));
    });
  }
  function retireReads(kind) {
    for (const [key, entry] of pendingReads) {
      if (kind && entry.kind !== kind) continue;
      pendingReads.delete(key);
      entry.retired=true;
      for(const waiter of [...entry.waiters])waiter.reject(cancelledRead());
    }
  }
  function readOnlyApi(kind,api,methods,{timeoutMs=30000}={}){
    const wrapped={...api};
    for(const name of methods){
      if(typeof api[name]!=="function")continue;
      wrapped[name]=(...args)=>{
        const binding=window.desktopAPI?.workspace?.binding?.()||{};
        const key=JSON.stringify([kind,name,binding.projectId,binding.contextEpoch,args]);
        const previous=pendingReads.get(key);
        if(previous)return waitFor(previous,timeoutMs,{allowRetired:true});
        const entry={kind,retired:false,waiters:new Set(),physical:null};
        let physical;
        try{physical=Promise.resolve(api[name](...args));}
        catch(error){physical=Promise.reject(error);}
        entry.physical=physical.finally(()=>{
          if(pendingReads.get(key)===entry)pendingReads.delete(key);
        });
        pendingReads.set(key,entry);
        return waitFor(entry,timeoutMs);
      };
    }
    return wrapped;
  }
  function deferActivation(start,retry){
    const promise=start(),owner=activeOwner;
    if(!owner)return false;
    for(const root of Object.values(roots))if(!root.childNodes.length){const note=document.createElement("p");note.className="project-mode-empty";note.textContent="Загрузка раздела…";root.append(note);}
    void Promise.resolve(promise).catch(error=>{
      if(activeOwner!==owner)return;
      const note=document.createElement("p");note.className="project-mode-error";note.textContent=String(error?.message||error);
      const button=document.createElement("button");button.type="button";button.textContent="Повторить загрузку";button.addEventListener("click",()=>{if(activeOwner===owner)retry();});roots.right.replaceChildren(note,button);
    });
    return true;
  }
  function activate(kind,{chatLabel}={}){
    roots.chat.inert=false;delete app.dataset.workflowDraftView;
    const owner=Symbol(kind);
    activeOwner=owner;
    // data-kind=checks makes the shared canvas transparent to input. Its next
    // owner must start without that private mode marker.
    delete roots.canvas.dataset.kind;
    window.CanvasUiAdapters?.watch(roots.canvas,kind);
    app.classList.add("workspace-function-mode");
    app.dataset.workspaceFunction=kind;
    setBaseSceneHidden(kind!=="project-checks"&&kind!=="project-logging");
    for(const root of Object.values(roots))root.hidden=false;
    chatHost.setAttribute("aria-label",chatLabel||nativeChatLabel);
    if(['project-workflow','project-checks','ui-design','project-content','project-cleanup','project-logging','project-autotests','experimental-testing'].includes(kind))window.SharedChatView?.loading(roots.chat,{kind});
    return owner;
  }
  function deactivate(owner){
    if(owner!==activeOwner)return false;
    roots.chat.inert=false;delete app.dataset.workflowDraftView;
    window.CanvasUiAdapters?.unwatch(roots.canvas);
    window.SharedChatView?.dispose(roots.chat);
    activeOwner=null;
    app.classList.remove("workspace-function-mode");
    setBaseSceneHidden(false);
    delete app.dataset.workspaceFunction;
    delete roots.canvas.dataset.kind;
    for(const root of Object.values(roots)){root.hidden=true;root.replaceChildren();}
    chatHost.setAttribute("aria-label",nativeChatLabel);
    return true;
  }
  window.WorkspaceModeHost={app,workspaceBody,viewport,leftHost,rightHost,chatHost,roots,activate,deactivate,readOnlyApi,retireReads,deferActivation,get activeOwner(){return activeOwner;}};
})();
