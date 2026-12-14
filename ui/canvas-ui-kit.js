"use strict";
((global)=>{
  if(global.CanvasUiKit)return;
  const instances=new WeakMap(),nativeTriggers=new WeakMap(),menuPresenters=new WeakMap(),icons=new Set(['preview','library','compare','view','outline','reading','catalog','journal','groups','text','fit','check','search','more','back','chevron']);
  const el=(tag,className,text)=>{const n=document.createElement(tag);n.className=className;if(text!=null)n.textContent=text;return n;};
  function icon(id){if(!icons.has(id))throw new Error('Unknown Canvas icon: '+id);const n=el('span','canvas-ui-icon');n.setAttribute('aria-hidden','true');n.style.setProperty('--canvas-ui-icon-url',`url("${new URL(`assets/canvas-ui/${id}@3x.png`,document.baseURI).href}")`);return n;}
  function bounds(anchor,scope=anchor){
    const r=anchor.getBoundingClientRect();let left=r.left,right=r.right;
    const a=document.getElementById('leftDivider')?.getBoundingClientRect(),b=document.getElementById('rightDivider')?.getBoundingClientRect();
    if(a?.width&&a.right>left&&a.right<right)left=a.right;
    if(b?.width&&b.left<right&&b.left>left)right=b.left;
    const chat=document.getElementById('codexChatPanel');
    if(document.getElementById('appShell')?.classList.contains('codex-layout-left')&&chat){const c=chat.getBoundingClientRect();if(c.right>left&&c.right<right)left=c.right;}
    let edge=right-8,scrollbarLeft=null;
    // A tool may scroll its inner surface while the viewport itself does not.
    // Reserve the real track width at the canvas edge, including native DPI.
    for(const node of [scope,...scope.querySelectorAll('div,section,article,main')]){
      if(node.clientHeight<60||node.offsetWidth<=node.clientWidth||node.closest('.canvas-ui-menu,.canvas-ui-native-store'))continue;
      const rect=node.getBoundingClientRect();if(!rect.width||Math.abs(rect.right-right)>24)continue;
      const style=getComputedStyle(node);if(!['auto','scroll','overlay'].includes(style.overflowY))continue;
      const track=node.offsetWidth-node.clientWidth-(parseFloat(style.borderLeftWidth)||0)-(parseFloat(style.borderRightWidth)||0);if(track<1)continue;
      const start=rect.left+(node.clientLeft+node.clientWidth)*(rect.width/node.offsetWidth);
      if(start-3<edge){edge=start-3;scrollbarLeft=start;}
    }
    return {left:left+8,top:r.top+8,right:edge,width:Math.max(0,edge-left-8),scrollbarLeft};
  }
  function buttonLabel(node,label,iconId,primary=false){
    const previousLabel=node.querySelector(':scope > .canvas-ui-label');
    const text=label||node.getAttribute('aria-label')||node.title||node.textContent.trim();
    node.classList.add('canvas-ui-control');if(primary)node.classList.add('canvas-ui-primary');
    node.type='button';node.dataset.canvasUiInteractive='';node.setAttribute('aria-label',text);if(!node.title)node.title=text;
    node.replaceChildren(...(iconId?[icon(iconId)]:[]),el('span','canvas-ui-label',text));
    if(previousLabel)global.CanvasI18n?.retargetTextBinding?.(previousLabel,node.querySelector(':scope > .canvas-ui-label'));
    global.CanvasI18n?.retargetTextBinding?.(node,node.querySelector(':scope > .canvas-ui-label'));
    return node;
  }
  function segments(group){
    if(group.hasAttribute('data-canvas-ui-segments'))return;group.dataset.canvasUiSegments='';
    for(const button of group.querySelectorAll(':scope>button'))if(!button.hasAttribute('aria-pressed'))button.setAttribute('aria-pressed',String(button.classList.contains('active')));
    group.addEventListener('keydown',event=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;const choices=[...group.querySelectorAll(':scope>button:not(:disabled)')],index=choices.indexOf(event.target);if(index<0)return;event.preventDefault();const next=event.key==='Home'?0:event.key==='End'?choices.length-1:(index+(event.key==='ArrowRight'?1:-1)+choices.length)%choices.length;choices[next]?.focus({preventScroll:true});choices[next]?.click();});
  }
  function captureFocus(root){const node=document.activeElement;if(!node||!root.contains(node)||!node.matches('input,textarea,select,button'))return null;return {node,tag:node.tagName,attributes:[...node.attributes].filter(a=>['id','name','type','aria-label','placeholder'].includes(a.name)||a.name.startsWith('data-')&&!/state|revision|pending|loading/.test(a.name)).map(a=>[a.name,a.value]),start:node.selectionStart,end:node.selectionEnd,scroll:node.scrollTop};}
  function restoreFocus(root,record){
    if(!record)return false;
    const candidate=record.node.isConnected&&root.contains(record.node)?record.node
      : [...root.querySelectorAll(record.tag)].find(node=>record.attributes.every(([key,value])=>node.getAttribute(key)===value));
    if(!candidate||candidate.disabled||candidate.closest('[hidden]'))return false;
    // A retained field can have a more recent selection by the time a deferred restore runs.
    if(candidate===record.node&&document.activeElement===candidate)return true;
    candidate.focus({preventScroll:true});
    if(record.start!=null&&candidate.setSelectionRange)try{candidate.setSelectionRange(record.start,record.end);}catch(_){}
    candidate.scrollTop=record.scroll;
    return document.activeElement===candidate;
  }
  function mount({root,anchor=document.getElementById('viewport')||root,left=[],right=[],kind='',contextKey=''}){
    const previous=instances.get(root),restore=previous?.snapshot();previous?.dispose();
    const shell=el('div','canvas-ui-overlay');shell.dataset.canvasUiInteractive='';shell.dataset.canvasUiKind=kind;shell.setAttribute('aria-label','Навигация и действия полотна');
    const leading=el('nav','canvas-ui-left'),trailing=el('div','canvas-ui-right');leading.setAttribute('aria-label','Навигация полотна');trailing.setAttribute('aria-label','Действия полотна');shell.append(leading,trailing);
    for(const [node,key] of [[shell,'shell.canvas.controls'],[leading,'shell.canvas.navigation'],[trailing,'shell.canvas.actions']]){
      global.CanvasI18n?.bind(node,key,{attribute:'aria-label'});
    }
    const menus=new Set(),disclosures=new Map(),disposers=[],controllers=[],store=el('div','canvas-ui-native-store');store.hidden=true;root.append(store,shell);
    let dead=false,frame=0,openMenu=null,lastFocus=null,interacted=false;
    const listen=(target,event,fn,opts)=>{target.addEventListener(event,fn,opts);disposers.push(()=>target.removeEventListener(event,fn,opts));};
    const valid=()=>!dead&&shell.isConnected&&root.isConnected&&!shell.hidden&&!root.closest('[hidden]');
    function labelBinding(node,key,menu=null){const i18n=global.CanvasI18n;if(!key||!i18n?.getState().applied)return;for(const [target,attribute]of [[node.querySelector(':scope > .canvas-ui-label'),null],[node,'title'],[node,'aria-label'],[menu,'aria-label']])if(target)disposers.push(i18n.bind(target,key,{attribute}));}
    function closeMenu(focus=false){const entry=openMenu;if(!entry)return;openMenu=null;entry.anchor.setAttribute('aria-expanded','false');entry.menu.hidden=true;if(entry.menu.matches?.(':popover-open'))entry.menu.hidePopover();const target=entry.positionAnchor||entry.anchor;if(focus&&target.isConnected)target.focus({preventScroll:true});}
    function positionMenu(entry){const r=(entry.positionAnchor||entry.anchor).getBoundingClientRect();entry.menu.style.maxWidth=Math.max(120,Math.min(420,innerWidth-16))+'px';entry.menu.style.maxHeight=Math.max(80,innerHeight-32)+'px';const m=entry.menu.getBoundingClientRect();entry.menu.style.left=Math.max(8,Math.min(r.left,innerWidth-m.width-8))+'px';entry.menu.style.top=Math.max(8,Math.min(r.bottom+6,innerHeight-m.height-8))+'px';}
    function disclosure(label,iconId,build,{id=label,primary=false}={}){
      const trigger=buttonLabel(el('button',''),label,iconId,primary);trigger.classList.add('canvas-ui-disclosure');trigger.dataset.canvasUiKey=id;trigger.setAttribute('aria-haspopup','menu');trigger.setAttribute('aria-expanded','false');
      const menu=el('div','canvas-ui-menu');menu.dataset.canvasUiInteractive='';menu.setAttribute('role','menu');menu.setAttribute('aria-label',label);menu.hidden=true;root.append(menu);menus.add(menu);
      const entry={menu,anchor:trigger,id};disclosures.set(id,entry);
      function reveal(){entry.positionAnchor=openMenu?.menu.contains(trigger)?openMenu.positionAnchor||openMenu.anchor:trigger;closeMenu();build(menu);for(const button of menu.querySelectorAll('button.canvas-ui-control')){const radio=button.matches('[data-ud-mode],[data-autotests-density],[data-logging-event-view]'),checked=radio?button.classList.contains('active'):button.hasAttribute('aria-pressed')?button.getAttribute('aria-pressed')==='true':null;button.setAttribute('role',checked==null?'menuitem':radio?'menuitemradio':'menuitemcheckbox');if(checked!=null)button.setAttribute('aria-checked',String(checked));}menu.hidden=false;menu.style.position='fixed';menu.style.inset='auto';if(typeof menu.showPopover==='function'){menu.setAttribute('popover','manual');menu.showPopover();}openMenu=entry;trigger.setAttribute('aria-expanded','true');positionMenu(entry);}
      trigger.addEventListener('click',()=>{if(openMenu===entry)closeMenu();else reveal();});
      menuPresenters.set(menu,()=>{if(openMenu===entry)return ()=>{};reveal();return ()=>{if(openMenu===entry)closeMenu();};});
      trigger.addEventListener('keydown',event=>{if(['ArrowDown','ArrowUp'].includes(event.key)){event.preventDefault();if(openMenu!==entry)trigger.click();const options=[...menu.querySelectorAll('button:not(:disabled),input:not(:disabled),select:not(:disabled),a[href]')];(event.key==='ArrowUp'?options.at(-1):options[0])?.focus();}});
      menu.addEventListener('keydown',event=>{if(event.target.matches('input,textarea,select,[contenteditable=true]'))return;if(['ArrowDown','ArrowUp','Home','End'].includes(event.key)){event.preventDefault();const buttons=[...menu.querySelectorAll('button:not(:disabled)')],i=buttons.indexOf(document.activeElement);const next=event.key==='Home'?0:event.key==='End'?buttons.length-1:(i+(event.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length;buttons[next]?.focus();}});
      return {trigger,menu,open:()=>trigger.click(),id};
    }
    function nativeButton(node,options={}){
      if(options.icon&&!options.primary)node.classList.add('canvas-ui-icon-only');
      buttonLabel(node,options.label,options.icon,options.primary);
      labelBinding(node,options.labelKey);
      if(options.titleKey&&global.CanvasI18n?.getState().applied)disposers.push(global.CanvasI18n.bind(node,options.titleKey,{attribute:'title'}));
      return node;
    }
    function select(node,options={}){
      store.append(node);const label=options.label||node.getAttribute('aria-label')||'Выбрать';
      const menuOptions=new Map();
      const d=disclosure(label,options.icon,menu=>{menu.replaceChildren();menuOptions.clear();for(const value of node.options){if(value.hidden)continue;const item=el('button','canvas-ui-menu-item',value.textContent);item.type='button';item.disabled=node.disabled||value.disabled;item.setAttribute('role','menuitemradio');item.setAttribute('aria-checked',String(value.selected));item.addEventListener('click',()=>{if(!valid()||node.disabled||value.disabled)return;const changed=node.value!==value.value;node.value=value.value;closeMenu(true);if(changed)node.dispatchEvent(new Event('change',{bubbles:true}));sync();});menuOptions.set(value,item);menu.append(item);}}, {id:options.id||options.label||node.getAttribute('aria-label')||node.name||node.dataset.canvasUiKey||label});
      d.trigger.classList.add('canvas-ui-select');d.trigger.append(icon('chevron'));nativeTriggers.set(node,d.trigger);d.trigger.dataset.helpNativeId=node.id||node.name||[...node.attributes].find(a=>a.name.startsWith('data-'))?.value||'';
      function sync(){
        const i18n=window.CanvasI18n,caption=options.labelKey&&i18n?.getState().applied?i18n.t(options.labelKey):label;
        d.trigger.disabled=node.disabled||!node.options.length;
        const text=node.selectedOptions[0]?.textContent||caption;
        d.trigger.querySelector('.canvas-ui-label').textContent=options.prefix?options.prefix+': '+text:text;
        d.trigger.title=caption+': '+text;d.trigger.setAttribute('aria-label',d.trigger.title);d.menu.setAttribute('aria-label',caption);
        if(!d.menu.hidden)for(const [option,item]of menuOptions)if(item.textContent!==option.textContent)item.textContent=option.textContent;
      }
      const observer=new MutationObserver(sync);observer.observe(node,{attributes:true,childList:true,characterData:true,subtree:true});disposers.push(()=>observer.disconnect());listen(node,'change',sync);controllers.push(sync);if(options.labelKey&&window.CanvasI18n)disposers.push(window.CanvasI18n.subscribe(sync));sync();return d.trigger;
    }
    function item(value){
      if(!value)return null;if(value instanceof Node){if(value.matches?.('button'))return nativeButton(value);if(value.matches?.('select'))return select(value);value.classList.add('canvas-ui-native');return value;}
      if(value.kind==='select')return select(value.node,value);
      if(value.kind==='button')return nativeButton(value.node,value);
      if(value.kind==='action'){const n=buttonLabel(el('button',''),value.label,value.icon,value.primary);labelBinding(n,value.labelKey);n.disabled=Boolean(value.disabled);if(value.reason)n.title=value.reason;if(value.checked!=null)n.setAttribute('aria-pressed',String(value.checked));n.addEventListener('click',()=>{if(valid()&&!n.disabled)value.run?.(n);});return n;}
      if(value.kind==='menu'){
        const children=value.items?.map(item).filter(Boolean)||[];
        const d=disclosure(value.label,value.icon||'view',menu=>{if(value.build)value.build(menu);else if(!menu.childNodes.length)menu.append(...children);},{id:value.id||value.label});
        d.trigger.classList.add('canvas-ui-icon-only');labelBinding(d.trigger,value.labelKey,d.menu);
        // Keep native query targets mounted even while their menu is closed.
        if(children.length)d.menu.append(...children);return d.trigger;
      }
      if(value.kind==='content-menu'){const d=disclosure(value.label,value.icon,menu=>{if(!menu.contains(value.node))menu.append(value.node);},{id:value.id||value.label});d.trigger.classList.add('canvas-ui-icon-only');labelBinding(d.trigger,value.labelKey,d.menu);d.menu.append(value.node);return d.trigger;}
      if(value.kind==='group'){const group=el('div','canvas-ui-capsule'+(value.segmented?' canvas-ui-segments':''));group.setAttribute('role','group');group.setAttribute('aria-label',value.label||'Группа');if(value.labelKey&&global.CanvasI18n?.getState().applied)disposers.push(global.CanvasI18n.bind(group,value.labelKey,{attribute:'aria-label'}));for(const v of value.items||[]){const child=item(v);if(child)group.append(child);}if(value.segmented)segments(group);return group;}
      if(value.node){value.node.classList.add('canvas-ui-native');return value.node;}return null;
    }
    for(const value of left){const n=item(value);if(n)leading.append(n.classList.contains('canvas-ui-capsule')?n:wrap(n));}
    for(const value of right){const n=item(value);if(n)trailing.append(n.classList.contains('canvas-ui-capsule')?n:wrap(n));}
    function wrap(n){const c=el('div','canvas-ui-capsule');c.append(n);return c;}
    function layout(){frame=0;if(!valid())return;const r=bounds(anchor,root);Object.assign(shell.style,{left:r.left+'px',top:r.top+'px',width:r.width+'px'});shell.dataset.scrollbarLeft=r.scrollbarLeft==null?'':String(r.scrollbarLeft);shell.dataset.iconsOnly='false';const full=leading.scrollWidth+trailing.scrollWidth+12;shell.dataset.iconsOnly=String(full>r.width);shell.dataset.overflow=String(leading.scrollWidth+trailing.scrollWidth+12>r.width+1);if(openMenu)positionMenu(openMenu);}
    function schedule(){if(!dead&&!frame)frame=requestAnimationFrame(layout);}
    listen(document,'pointerdown',event=>{interacted=true;if(openMenu&&!event.composedPath().includes(openMenu.menu)&&!event.composedPath().includes(openMenu.anchor))closeMenu();},true);
    listen(document,'focusin',()=>{if(document.activeElement&&document.activeElement!==document.body)interacted=true;lastFocus=captureFocus(root);},true);
    // A new user gesture takes precedence over the previous render's snapshot.
    // Otherwise deferred restore can toggle a newly opened menu closed, or
    // reopen it after Escape during a native refresh.
    listen(root,'pointerdown',()=>{interacted=true;},true);
    listen(root,'keydown',()=>{interacted=true;},true);
    listen(root,'input',event=>{if(event.target===document.activeElement)lastFocus=captureFocus(root);},true);
    listen(document,'keydown',event=>{if(event.key==='Escape'||root.contains(event.target))interacted=true;if(event.key==='Escape'&&openMenu&&!event.target.closest?.('dialog[open],.ia-dialog-overlay,.modal.show')){event.preventDefault();event.stopImmediatePropagation();closeMenu(true);}},true);
    listen(window,'resize',schedule);listen(root,'scroll',schedule,{passive:true});
    const ro=new ResizeObserver(schedule);ro.observe(anchor);ro.observe(root);for(const node of root.querySelectorAll('div,section,article,main'))if(['auto','scroll','overlay'].includes(getComputedStyle(node).overflowY))ro.observe(node);for(const id of ['leftSidebar','inspector','codexChatPanel']){const n=document.getElementById(id);if(n)ro.observe(n);}disposers.push(()=>ro.disconnect());
    const mo=new MutationObserver(schedule);mo.observe(document.documentElement,{attributes:true,attributeFilter:['style','class','data-ui-density']});disposers.push(()=>mo.disconnect());
    document.fonts?.ready.then(schedule);schedule();
    const instance={shell,layout,schedule,setVisible(value){shell.hidden=!value;if(!value)closeMenu();else schedule();},snapshot:()=>({contextKey,menu:openMenu?.id,focus:captureFocus(root)||lastFocus}),dispose(){if(dead)return;dead=true;cancelAnimationFrame(frame);closeMenu();for(const dispose of disposers)dispose();for(const m of menus)m.remove();shell.remove();store.remove();if(instances.get(root)===instance)instances.delete(root);}};
    instances.set(root,instance);
    if(restore?.contextKey===contextKey)requestAnimationFrame(()=>{if(valid()&&!interacted){const entry=disclosures.get(restore.menu),trigger=entry?.anchor;function reopen(value){if(!value||value.anchor.getAttribute('aria-expanded')==='true')return;const parentMenu=value.anchor.closest('.canvas-ui-menu'),parent=[...disclosures.values()].find(item=>item.menu===parentMenu);if(parent)reopen(parent);value.anchor.click();}reopen(entry);if(!restoreFocus(root,restore.focus))(entry?.positionAnchor||trigger)?.focus({preventScroll:true});}});
    return instance;
  }
  function unmount(root){instances.get(root)?.dispose();}
  function capsule(node,variant='object'){
    if(!node)return;node.dataset.canvasUiVariant=variant;node.classList.add('canvas-ui-object');
    const head=node.querySelector(':scope>header,:scope>.node-head,:scope>.ia-document-head,:scope>.implementation-capsule-head');if(head)header(head);
  }
  function breadcrumbs({parentLabel,current,onBack}){const nav=el('nav','canvas-ui-breadcrumbs');nav.setAttribute('aria-label','Путь документа');const back=buttonLabel(el('button',''),parentLabel,'back');back.addEventListener('click',onBack);const separator=el('span','canvas-ui-breadcrumb-separator','›');separator.setAttribute('aria-hidden','true');current.setAttribute('aria-current','page');nav.append(back,separator,current);return nav;}
  function header(node){
    if(!node||node.hasAttribute('data-canvas-ui-header'))return;node.dataset.canvasUiHeader='';node.classList.add('canvas-ui-capsule-header');
    const title=el('div','canvas-ui-header-content'),actions=el('div','canvas-ui-header-actions');actions.dataset.canvasUiInteractive='';
    for(const child of [...node.childNodes]){if(child.nodeType===1&&child.matches('button,.node-actions,.ia-document-actions,.implementation-capsule-actions')&&!child.hasAttribute('data-canvas-ui-heading'))actions.append(child);else title.append(child);}node.append(title,actions);
  }
  function documentTools({root,selected,identity,bodySelector='.project-document-body',idFor=sheet=>sheet.dataset.projectSheet}){
    const body=()=>selected()?.querySelector(bodySelector),key=sheet=>'vsc-document-reading-v1:'+identity()+':'+idFor(sheet);
    function read(sheet){try{return JSON.parse(localStorage.getItem(key(sheet))||'{}');}catch(_){return {};}}
    function apply(sheet,p){const n=sheet?.querySelector(bodySelector);if(!n)return;if(p.fontSize)n.style.fontSize=p.fontSize+'px';if(p.brightness)n.style.color=`color-mix(in srgb, ${getComputedStyle(sheet).color} ${p.brightness}%, transparent)`;}
    for(const sheet of root.querySelectorAll('[data-project-sheet]'))apply(sheet,read(sheet));
    function change(property,delta,min,max){const sheet=selected(),n=body();if(!n)return;const p=read(sheet);p[property]=Math.max(min,Math.min(max,(Number(p[property])||(property==='fontSize'?parseFloat(getComputedStyle(n).fontSize):100))+delta));apply(sheet,p);try{localStorage.setItem(key(sheet),JSON.stringify(p));}catch(_){}}
    const i18n=global.CanvasI18n;
    const action=(label,labelKey,run)=>({kind:'action',label,labelKey,run,disabled:!body()});
    const outline={kind:'menu',id:'document-outline',label:'Оглавление документа',labelKey:'capsule.reading.documentOutline',icon:'outline',build(menu){
      menu.replaceChildren();
      const sheet=selected(),headings=[...sheet?.querySelectorAll(bodySelector+' h1,'+bodySelector+' h2,'+bodySelector+' h3,'+bodySelector+' h4,'+bodySelector+' h5,'+bodySelector+' h6')||[]];
      if(!headings.length){
        const empty=el('p','','В выбранном документе нет доступных заголовков.');
        menu.append(empty);
        i18n?.bind(empty,'capsule.reading.noDocumentHeadings');
      }
      for(const heading of headings){
        const button=el('button','canvas-ui-menu-item',heading.textContent);
        button.type='button';
        button.addEventListener('click',()=>{
          if(heading.isConnected&&selected()===sheet){
            heading.scrollIntoView({block:'center',inline:'nearest'});
            heading.tabIndex=-1;
            heading.focus({preventScroll:true});
          }
        });
        menu.append(button);
      }
    }};
    const searchBox=el('div','canvas-ui-document-find');
    const input=el('input',''),result=el('output','','Введите текст');
    input.type='search';
    input.placeholder='Найти в выбранном документе';
    input.setAttribute('aria-label',input.placeholder);
    searchBox.append(input,result);
    for(const attribute of ['placeholder','aria-label'])i18n?.bind(input,'capsule.reading.findInSelectedDocument',{attribute});
    i18n?.bind(result,'capsule.reading.enterSearch');
    input.addEventListener('input',()=>{
      const n=body(),query=input.value.toLocaleLowerCase('ru'),walker=n&&document.createTreeWalker(n,NodeFilter.SHOW_TEXT);
      let found=null;
      if(query&&walker)while(walker.nextNode()){
        const index=walker.currentNode.textContent.toLocaleLowerCase('ru').indexOf(query);
        if(index>=0){found={node:walker.currentNode,index};break;}
      }
      if(found){
        const range=document.createRange();
        range.setStart(found.node,found.index);
        range.setEnd(found.node,found.index+query.length);
        const selection=document.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        found.node.parentElement.scrollIntoView({block:'center',inline:'nearest'});
      }
      const key=found?'foundInSelectedDocument':query?'notFound':'enterSearch';
      result.textContent=found?'Найдено в выбранном документе':query?'Не найдено':'Введите текст';
      i18n?.bind(result,'capsule.reading.'+key);
    });
    return {kind:'group',label:'Чтение документа',labelKey:'capsule.reading.reader',items:[
      outline,
      {kind:'menu',label:'Чтение',labelKey:'capsule.reading.controls',icon:'reading',items:[
        action('Увеличить текст','capsule.reading.fontUp',()=>change('fontSize',1,12,28)),
        action('Уменьшить текст','capsule.reading.fontDown',()=>change('fontSize',-1,12,28)),
        action('Сделать текст ярче','capsule.reading.brighten',()=>change('brightness',5,55,100)),
        action('Приглушить текст','capsule.reading.dimmer',()=>change('brightness',-5,55,100)),
        searchBox
      ]}
    ]};
  }
  global.CanvasUiKit={mount,unmount,capsule,header,breadcrumbs,segments,documentTools,icon,buttonLabel,bounds,get:root=>instances.get(root),visibleControl:node=>nativeTriggers.get(node)||node,presentMenu:node=>menuPresenters.get(node)?.()||(()=>{}),isInteractive:target=>Boolean(target?.closest?.('[data-canvas-ui-interactive]'))};
})(window);
