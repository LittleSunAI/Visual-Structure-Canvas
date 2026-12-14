"use strict";
((global)=>{
  if(global.CanvasContextMenus)return;
  const position=global.CanvasContextMenuPosition,icons=global.CanvasContextMenuIcons;
  if(!position||!icons)throw Error("Context menu resources must load before the controller");
  const providers=new Map(),surfaces=[],metrics={opens:0,closes:0,layouts:0,commands:0,errors:0};
  let host=null,epoch=0,session=null,frame=0,hoverTimer=0,leaveTimer=0,observer=null,dialogDepth=0,editableInvocation=null;
  const consumedPointers=new WeakSet();
  const editable=node=>Boolean(node?.closest?.('input:not([type=button]):not([type=submit]):not([type=checkbox]):not([type=radio]):not([type=color]),textarea,[contenteditable=true],[contenteditable=plaintext-only]'));
  const binding=()=>global.desktopAPI?.workspace?.binding?.()||{};
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  function roots(p){return (typeof p.roots==="function"?p.roots():[p.root]).filter(Boolean);}
  function key(p){const b=binding();return JSON.stringify([b.projectId,b.contextEpoch,b.accountGeneration,p.context?.()||null]);}
  function active(p){try{return p.active?.()!==false&&roots(p).some(n=>n.isConnected&&!n.hidden&&!n.closest('[hidden]'));}catch(_){return false;}}
  function valid(){return Boolean(session&&session.epoch===epoch&&active(session.provider)&&key(session.provider)===session.key);}
  function report(error){metrics.errors++;global.toast?.(error?.message||String(error),"error");}
  function create(tag,cls,text){const n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=text;return n;}
  function ensureHost(){
    if(host?.isConnected)return host;
    host=create("div","vsc-cm-host");host.id="canvasContextMenus";host.dataset.canvasUiInteractive="";host.setAttribute("popover","manual");document.body.append(host);
    host.addEventListener("pointerenter",()=>{clearTimeout(leaveTimer);leaveTimer=0;},true);
    host.addEventListener("keydown",onKey);
    host.addEventListener("wheel",event=>{event.stopPropagation();if(event.ctrlKey)event.preventDefault();},{passive:false});
    host.addEventListener("pointerdown",()=>{clearTimeout(leaveTimer);leaveTimer=0;},true);
    host.addEventListener("input",()=>{if(session)session.interacted=true;},true);
    observer=new ResizeObserver(schedule);return host;
  }
  function showHost(){ensureHost();if(typeof host.showPopover==="function"&&!host.matches(':popover-open'))host.showPopover();}
  function clearTimers(){clearTimeout(hoverTimer);clearTimeout(leaveTimer);hoverTimer=leaveTimer=0;}
  function closeFrom(depth){
    clearTimers();
    while(surfaces.length>depth){const s=surfaces.pop();observer?.unobserve(s.node);try{s.dispose?.();for(const dispose of s.localeDisposers||[])dispose();}catch(error){report(error);}s.node.remove();if(s.anchor){s.anchor.setAttribute("aria-expanded","false");s.anchor.querySelector('.vsc-cm-arrow')?.classList.remove("is-left");}}
    for(const s of surfaces)s.node.style.visibility="";
  }
  function close({focus=false,reason="dismiss",preserveNative=false}={}){
    if(!session)return;
    const prior=session;epoch++;session=null;editableInvocation=null;clearTimers();cancelAnimationFrame(frame);frame=0;closeFrom(0);observer?.disconnect();
    if(host?.matches?.(':popover-open'))host.hidePopover();
    if(prior.nativeRequestId&&!preserveNative)global.desktopAPI?.contextMenu?.dismiss?.(prior.nativeRequestId);
    metrics.closes++;
    if(focus&&prior.opener?.isConnected&&!prior.opener.closest('[hidden]'))prior.opener.focus?.({preventScroll:true});
    document.dispatchEvent(new CustomEvent("vsc-context-menu-closed",{detail:{owner:prior.provider.id,reason}}));
  }
  function view(){const v=global.visualViewport;return {x:v?.offsetLeft||0,y:v?.offsetTop||0,width:v?.width||innerWidth,height:v?.height||innerHeight};}
  function layout(){
    frame=0;if(!valid()){close({reason:"context-changed"});return;}
    const bounds=position.limits(view());
    const reads=[];
    for(const s of surfaces){s.node.style.maxWidth=bounds.width+"px";s.node.style.maxHeight=bounds.height+"px";}
    for(const s of surfaces)reads.push({size:s.node.getBoundingClientRect(),anchor:s.anchor?.getBoundingClientRect(),parent:s.parent?.node.getBoundingClientRect()});
    surfaces.forEach((s,i)=>{
      const r=reads[i];if(s.parent){r.parent=s.parent.node.getBoundingClientRect();r.anchor=s.anchor.getBoundingClientRect();if(r.anchor.bottom<r.parent.top||r.anchor.top>r.parent.bottom){closeFrom(i);return;}}
      const p=position.place({point:session.point,anchor:r.anchor,parent:r.parent,size:r.size,view:view(),preferred:s.side||"right"});
      for(const [name,value]of [["left",p.left+"px"],["top",p.top+"px"]])if(s.node.style[name]!==value)s.node.style[name]=value;
      s.node.style.visibility="visible";s.side=p.side;s.anchor?.querySelector('.vsc-cm-arrow')?.classList.toggle("is-left",p.side==="left");
      if(p.stacked&&s.parent){s.parent.node.style.visibility="hidden";if(!s.back){s.back=create("button","vsc-cm-row","Назад");s.back.type="button";s.back.prepend(icons.create("back"));s.back.addEventListener("click",()=>{closeFrom(s.depth);s.anchor?.focus({preventScroll:true});schedule();});s.node.prepend(s.back);s.node.style.visibility="hidden";schedule();}}
      else if(s.back){s.back.remove();s.back=null;schedule();}
    });
    for(const s of surfaces)if(s.pendingFocus&&s.node.style.visibility!=='hidden'){s.pendingFocus=false;(first(s)||s.node).focus({preventScroll:true});}
    metrics.layouts++;
  }
  function schedule(){if(session&&!frame)frame=requestAnimationFrame(layout);}
  function identity(item,index){return String(item.id||item.label||index);}
  function surface(items,{anchor=null,parent=null,item=null,form=false}={}){
    const depth=parent?parent.depth+1:0;
    closeFrom(depth);
    const node=create("div","vsc-cm-surface"+(form?" vsc-cm-form":""));node.dataset.cmDepth=String(depth);node.dataset.canvasUiInteractive="";node.style.visibility="hidden";node.setAttribute("role",form?"region":"menu");node.setAttribute("aria-label",item?.label||session.label||"Действия");node.tabIndex=-1;
    const s={node,depth,parent,anchor,item,side:parent?.side||"right",dispose:null,back:null,localeDisposers:[]};surfaces.push(s);host.append(node);observer.observe(node);
    const labelKey=item?.labelKey||(!parent&&session.provider.labelKey);
    if(labelKey&&global.CanvasI18n)s.localeDisposers.push(global.CanvasI18n.bind(node,labelKey,{attribute:'aria-label',args:item?.labelArgs||{}}));
    if(anchor)anchor.setAttribute("aria-expanded","true");
    node.addEventListener("scroll",schedule,{passive:true});
    if(form){
      const currentEpoch=epoch,formCurrent=()=>valid()&&epoch===currentEpoch&&surfaces.includes(s);
      const context={...session.context,current:formCurrent,container:node,anchor,close:()=>{closeFrom(depth);anchor?.focus({preventScroll:true});schedule();},relayout:schedule,
        duringDialog:async operation=>{dialogDepth++;try{return await operation();}finally{dialogDepth--;if(formCurrent())schedule();}}};
      try{s.dispose=item.form(context)||null;}catch(error){node.append(create("p","vsc-cm-error",error.message));report(error);}
      schedule();return s;
    }
    const list=typeof items==="function"?items(session.context):items;
    for(const [index,entry]of (list||[]).entries()){
      if(!entry||entry.hidden)continue;
      if(entry.separator){const line=create("div","vsc-cm-separator");line.setAttribute("role","separator");node.append(line);continue;}
      if(entry.caption){node.append(create("div","vsc-cm-caption",entry.caption));continue;}
      const b=create("button","vsc-cm-row"+(entry.danger?" is-danger":""));b.type="button";b.dataset.cmCommand=identity(entry,index);b.setAttribute("role",entry.checked!=null?"menuitemcheckbox":"menuitem");if(entry.checked!=null)b.setAttribute("aria-checked",String(entry.checked));b.disabled=Boolean(entry.disabled);b.title=entry.reason||entry.label||"";
      b.append(entry.icon?icons.create(entry.icon):create("span","vsc-cm-icon-space"),create("span","vsc-cm-label",entry.label));
      if(entry.labelKey&&global.CanvasI18n){s.localeDisposers.push(global.CanvasI18n.bind(b.querySelector('.vsc-cm-label'),entry.labelKey,{args:entry.labelArgs||{}}));if(!entry.reason)s.localeDisposers.push(global.CanvasI18n.bind(b,entry.labelKey,{attribute:'title',args:entry.labelArgs||{}}));}
      if(entry.current){const mark=icons.create("check");mark.classList.add("vsc-cm-current");b.append(mark);b.setAttribute("aria-current","true");}
      if(entry.children||entry.form){b.setAttribute("aria-haspopup",entry.form?"dialog":"menu");b.setAttribute("aria-expanded","false");const arrow=icons.create("chevron");arrow.classList.add("vsc-cm-arrow");b.append(arrow);}
      const open=focus=>{
        if(!valid()||b.disabled)return;
        const existing=surfaces[depth+1];if(existing?.anchor===b){if(focus)first(existing)?.focus();return;}
        const next=surface(entry.children,{anchor:b,parent:s,item:entry,form:Boolean(entry.form)});if(focus){next.pendingFocus=true;schedule();}
      };
      b.addEventListener("pointerenter",()=>{
        clearTimers();if(b.disabled)return;
        for(const other of node.querySelectorAll(':scope>.vsc-cm-row'))other.classList.toggle("is-active",other===b);
        if(entry.children)hoverTimer=setTimeout(()=>{hoverTimer=0;open(false);},150);
        else if(surfaces[depth+1]&&surfaces[depth+1].anchor!==b)leaveTimer=setTimeout(()=>{leaveTimer=0;if(valid())closeFrom(depth+1);},240);
      });
      b.addEventListener("click",event=>{event.preventDefault();event.stopPropagation();clearTimers();if(!valid()||b.disabled)return;if(entry.children||entry.form){open(true);return;}void execute(entry,b);});
      b.addEventListener("focus",()=>{if(!valid())return;for(const other of node.querySelectorAll(':scope>.vsc-cm-row'))other.classList.toggle('is-active',other===b);if(surfaces[depth+1]&&surfaces[depth+1].anchor!==b){closeFrom(depth+1);schedule();}});
      b._contextOpen=open;node.append(b);
    }
    if(!node.children.length){const empty=create("button","vsc-cm-row","Нет доступных действий");empty.type="button";empty.disabled=true;node.append(empty);}
    schedule();return s;
  }
  const first=s=>s.node.querySelector('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled)');
  async function execute(item,button){
    if(!valid()||button.disabled)return;
    const saved=session,context={...saved.context,current:()=>active(saved.provider)&&key(saved.provider)===saved.key};
    // Captured command/context survives closing the UI, but never a project change.
    close({reason:"command",preserveNative:Boolean(item.native)});metrics.commands++;
    document.dispatchEvent(new CustomEvent("vsc-context-command",{detail:{id:item.id,owner:saved.provider.id}}));
    try{if(context.current())await item.run?.(context,button);}catch(error){if(context.current())report(error);}finally{if(item.native&&saved.nativeRequestId)global.desktopAPI?.contextMenu?.dismiss?.(saved.nativeRequestId);}
  }
  function onKey(event){
    if(!valid())return;
    const s=surfaces.find(x=>x.node.contains(event.target))||surfaces.at(-1);if(!s)return;
    if(s.item?.form){
      if(event.key!=="Escape")return;
      if(event.target.matches('select:open')){event.stopPropagation();return;}
    }else if(editable(event.target))return;
    if(event.key==="Escape"||event.key==="ArrowLeft"){
      event.preventDefault();event.stopPropagation();if(s.depth){closeFrom(s.depth);s.anchor?.focus({preventScroll:true});schedule();}else close({focus:true,reason:"escape"});return;
    }
    if(s.item?.form)return;
    if(event.key==="Tab"){const opener=session.opener;close({reason:"tab"});opener?.focus?.({preventScroll:true});return;}
    if(event.key==="ArrowRight"){event.preventDefault();event.target._contextOpen?.(true);return;}
    if(["ArrowDown","ArrowUp","Home","End"].includes(event.key)){
      event.preventDefault();const rows=[...s.node.querySelectorAll(':scope>button:not(:disabled)')],i=rows.indexOf(document.activeElement);
      const next=event.key==="Home"?0:event.key==="End"?rows.length-1:(i+(event.key==="ArrowDown"?1:-1)+rows.length)%rows.length;rows[next]?.focus({preventScroll:true});
    }
  }
  function choose(event){
    for(const p of [...providers.values()].sort((a,b)=>(b.priority||0)-(a.priority||0))){if(!active(p)||!roots(p).some(root=>root===event.target||root.contains(event.target)))continue;const resolved=p.resolve?.(event);if(resolved===false)continue;return {provider:p,target:resolved||{}};}return null;
  }
  function open(p,target,event,{nativeRequestId=null,nativeItems=[]}={}){
    close({reason:"replace"});ensureHost();epoch++;
    const point={x:event.clientX,y:event.clientY};const context={...target,binding:{...binding()},point,invocationTarget:event.target,provider:p.id};
    session={provider:p,key:key(p),context,point,epoch,opener:document.activeElement,nativeRequestId,label:p.label||"Действия",interacted:false};
    let items;try{items=p.items(context)||[];}catch(error){close({reason:"error"});report(error);return false;}
    if(!nativeItems.length&&!context.selectionText){const selected=global.getSelection();if(selected?.rangeCount&&roots(p).some(root=>root.contains(selected.anchorNode)&&root.contains(selected.focusNode))){const text=selected.toString();if(text)items=[{id:p.id+":copy-selection",label:"Копировать выделенный текст",icon:"copy",run:()=>navigator.clipboard.writeText(text)},{separator:true},...items];}}
    if(nativeItems.length)items=[...nativeItems,{separator:true},...items];
    if(!items.some(item=>item&&!item.hidden&&!item.separator&&!item.caption)){close({reason:"empty"});return false;}
    showHost();const root=surface(items);layout();metrics.opens++;
    if(event.keyboard)first(root)?.focus({preventScroll:true});return true;
  }
  document.addEventListener("contextmenu",event=>{
    if(host?.contains(event.target)){event.preventDefault();return;}
    const chosen=choose(event);if(!chosen)return;
    if(editable(event.target)){
      editableInvocation={...chosen,event:{clientX:event.clientX,clientY:event.clientY,target:event.target,keyboard:event.detail===0},key:key(chosen.provider),selection:captureSelection(event.target)};
      // Native owner forwards edit flags/spelling. Do not prevent that event.
      return;
    }
    event.preventDefault();event.stopImmediatePropagation();open(chosen.provider,chosen.target,event);
  },true);
  document.addEventListener("pointerdown",event=>{
    if(event.button!==0||!session)return;
    const path=event.composedPath();if(path.includes(host)||surfaces.some(s=>path.includes(s.anchor)))return;
    if(dialogDepth||event.target.closest?.('dialog[open],.ia-dialog-overlay,.modal.show'))return;
    const onCanvas=event.target.closest?.('#viewport,.workspace-mode-canvas-slot');
    const action=event.target.closest?.('button,a,input,select,textarea,[role=button],[role=tab],[contenteditable=true]');
    if(onCanvas&&!action){consumedPointers.add(event);event.preventDefault();event.stopImmediatePropagation();}
    close({reason:"outside"});
  },true);
  document.addEventListener("wheel",event=>{if(session&&!host?.contains(event.target)&&!dialogDepth)close({reason:"scroll-outside"});},{capture:true,passive:true});
  document.addEventListener("keydown",event=>{
    if(event.key==="Escape"&&session&&!host?.contains(event.target)&&!document.querySelector('dialog[open],.ia-dialog-overlay,.modal.show')){event.preventDefault();event.stopImmediatePropagation();close({focus:true,reason:"escape"});return;}
    if((event.key==="ContextMenu"||event.key==="F10"&&event.shiftKey)&&!editable(event.target)){
      const chosen=choose(event);if(!chosen)return;event.preventDefault();const r=event.target.getBoundingClientRect();open(chosen.provider,chosen.target,{target:event.target,clientX:r.left+Math.min(20,r.width/2),clientY:r.top+Math.min(20,r.height/2),keyboard:true});
    }
  },true);
  global.addEventListener("resize",schedule);global.visualViewport?.addEventListener("resize",schedule);
  global.addEventListener("blur",()=>{if(!dialogDepth&&!document.querySelector('dialog[open],.ia-dialog-overlay,.modal.show'))close({reason:"blur"});});
  for(const name of ["vsc-project-opened","vsc-idea-architect-route-changed","account-generation:changed"])global.addEventListener(name,()=>close({reason:"owner-changed"}));
  // Only the shell's ownership attributes are observed, never canvas contents.
  const shell=document.getElementById('appShell');if(shell)new MutationObserver(()=>{if(session&&!valid())close({reason:'owner-changed'});}).observe(shell,{attributes:true,attributeFilter:['class','data-workspace-function']});
  function captureSelection(target){const el=target.closest('input,textarea,[contenteditable=true],[contenteditable=plaintext-only]');if(!el)return null;const selection=global.getSelection();return {el,value:el.value,html:el.isContentEditable?el.innerHTML:null,start:el.selectionStart,end:el.selectionEnd,direction:el.selectionDirection,range:selection?.rangeCount?selection.getRangeAt(0).cloneRange():null};}
  function restoreSelection(snapshot){if(!snapshot?.el?.isConnected||snapshot.el.value!==snapshot.value||snapshot.el.isContentEditable&&snapshot.el.innerHTML!==snapshot.html)return false;
    if(snapshot.start!=null&&(snapshot.el.selectionStart!==snapshot.start||snapshot.el.selectionEnd!==snapshot.end))return false;
    if(snapshot.el.isContentEditable){const current=global.getSelection();if(current?.rangeCount){const range=current.getRangeAt(0);if(!snapshot.el.contains(range.commonAncestorContainer)||range.startContainer!==snapshot.range?.startContainer||range.endContainer!==snapshot.range?.endContainer||range.startOffset!==snapshot.range?.startOffset||range.endOffset!==snapshot.range?.endOffset)return false;}}
    try{snapshot.el.focus({preventScroll:true});if(snapshot.start!=null)snapshot.el.setSelectionRange(snapshot.start,snapshot.end,snapshot.direction);else if(snapshot.range){const selected=global.getSelection();selected.removeAllRanges();selected.addRange(snapshot.range);}return true;}catch(_){return false;}}
  async function receiveNative(request){
    const invocation=editableInvocation;editableInvocation=null;
    if(!invocation||request.frameIsMain!==true||!active(invocation.provider)||invocation.key!==key(invocation.provider)||!invocation.event.target.isConnected)return global.desktopAPI.contextMenu.reply({requestId:request.requestId,handled:false});
    const snapshot=captureSelection(invocation.event.target)||invocation.selection;
    const capturedEpoch=epoch,accepted=await global.desktopAPI.contextMenu.reply({requestId:request.requestId,handled:true});
    if(!accepted?.accepted||capturedEpoch!==epoch||!active(invocation.provider)||invocation.key!==key(invocation.provider)||!invocation.event.target.isConnected){global.desktopAPI.contextMenu.dismiss(request.requestId);return {handled:false};}
    const nativeItems=(request.actions||[]).map(a=>a.separator?{separator:true}:{id:"edit:"+a.id,native:true,label:a.label,disabled:!a.enabled,icon:a.id==="copy"?"copy":a.id==="cut"?"edit":a.id==="paste"?"document":undefined,run:async()=>{if(!restoreSelection(snapshot))throw Error("Текст изменился. Откройте меню заново.");await global.desktopAPI.contextMenu.execute({requestId:request.requestId,action:a.id});}});
    invocation.event.keyboard=request.menuSourceType==="keyboard";
    return {handled:open(invocation.provider,invocation.target,invocation.event,{nativeRequestId:request.requestId,nativeItems})};
  }
  global.CanvasContextMenus=Object.freeze({
    register(p){if(!p?.id||!p.items)throw Error("Invalid context-menu provider");providers.set(p.id,p);return()=>{if(session?.provider===p)close({reason:"unregister"});providers.delete(p.id);};},
    close,restore(){if(valid()){showHost();schedule();}},open(id,target,event){const p=providers.get(id);return p&&active(p)?open(p,target,event):false;},schedule,
    owns(root){return [...providers.values()].some(p=>active(p)&&roots(p).includes(root));},
    receiveNative,isInteractive:node=>Boolean(host?.contains(node)),consumed:event=>consumedPointers.has(event),
    debug:()=>({epoch,owner:session?.provider.id||null,providers:[...providers.keys()],depth:surfaces.length,framePending:Boolean(frame),timerCount:Number(Boolean(hoverTimer))+Number(Boolean(leaveTimer)),surfaces:surfaces.map(s=>({depth:s.depth,form:Boolean(s.item?.form),rect:s.node.getBoundingClientRect().toJSON()})),metrics:{...metrics}})
  });
  global.desktopAPI?.contextMenu?.onRequest?.(request=>{void receiveNative(request).catch(error=>{global.desktopAPI.contextMenu.dismiss(request.requestId);if(session)close({reason:'native-bridge-error'});});});
  global.desktopAPI?.contextMenu?.onOwnerChanged?.(()=>close({reason:'owner-changed'}));
  const unsubscribeLocale=global.CanvasI18n?.subscribe(()=>{if(session)close({reason:'locale-changed'});});global.addEventListener('unload',()=>unsubscribeLocale?.(),{once:true});
})(window);
