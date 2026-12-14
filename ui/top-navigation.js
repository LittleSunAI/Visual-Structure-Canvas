"use strict";

(()=>{
  const toolbar=document.querySelector('.toolbar'),titlebar=document.querySelector('.window-titlebar'),titlebarDrag=document.querySelector('.window-titlebar-drag'),slots=document.getElementById('workspaceProjectSlots');
  if(!toolbar||!titlebar||!titlebarDrag)return;
  const nav=toolbar.querySelector('.workspace-view-switch'),functions=toolbar.querySelector('.workspace-function-group');
  let frame=null,updating=false;
  const iconSources={ideaMapView:'assets/top-navigation/ideas@3x.png',codeMapView:'assets/advisor-ui/code.png',ideaArchitectView:'assets/top-navigation/ideas@3x.png',projectWorkflowView:'assets/top-navigation/implement@3x.png',projectChecksView:'assets/top-navigation/check@3x.png',experimentalTestingView:'assets/top-navigation/testing@3x.png',projectCleanupView:'assets/top-navigation/cleanup@3x.png',projectLoggingView:'assets/top-navigation/logging@3x.png',projectContentView:'assets/top-navigation/content@3x.png',uiDesignView:'assets/top-navigation/design@3x.png',projectAutotestsView:'assets/top-navigation/autotests@3x.png',saveProject:'assets/top-navigation/save@3x.png',codexProjectRules:'assets/top-navigation/rules@3x.png',workspaceControlCenterButton:'assets/top-navigation/center@3x.png'};
  for(const [id,source]of Object.entries(iconSources)){
    const button=document.getElementById(id),icon=button?.querySelector('.adaptive-icon,.global-action-icon');if(!icon)continue;
    icon.replaceChildren();icon.classList.add('topnav-icon');icon.setAttribute('aria-hidden','true');icon.style.setProperty('--topnav-icon-url',`url("${new URL(source,document.baseURI).href}")`);
    if(!button.hasAttribute('aria-label'))button.setAttribute('aria-label',button.title||button.textContent.trim());
  }
  const visibleChildren=element=>[...element.children].filter(child=>!child.hidden&&getComputedStyle(child).display!=='none');
  const outside=(box,host)=>box.left<host.left-1||box.right>host.right+1||box.top<host.top-1||box.bottom>host.bottom+1;
  const overlapping=(a,b)=>a.right>b.left+1&&a.left<b.right-1&&a.bottom>b.top+1&&a.top<b.bottom-1;
  function fitTitlebar(){
    const overflow=()=>{const host=titlebarDrag.getBoundingClientRect(),boxes=visibleChildren(titlebarDrag).filter(n=>!n.classList.contains('workspace-capacity')).map(n=>n.getBoundingClientRect());return titlebarDrag.scrollWidth>titlebarDrag.clientWidth+1||boxes.some(b=>outside(b,host))||boxes.some((b,i)=>boxes.slice(i+1).some(c=>overlapping(b,c)));};
    titlebar.dataset.density='0';for(let level=0;level<3&&overflow();level++)titlebar.dataset.density=String(level+1);
  }
  function measureFullWidth(){
    // The actual captions are measured without shrinking and restored before paint.
    const previous=toolbar.dataset.toolsMode||'full';toolbar.dataset.toolsMode='full';
    const style=getComputedStyle(toolbar),left=toolbar.querySelector('.toolbar-left'),right=toolbar.querySelector('.toolbar-right');
    const width=left.getBoundingClientRect().width+nav.getBoundingClientRect().width+right.getBoundingClientRect().width+2*(parseFloat(style.columnGap)||0)+(parseFloat(style.paddingLeft)||0)+(parseFloat(style.paddingRight)||0);
    toolbar.dataset.toolsMode=previous;return width;
  }
  function update(){
    frame=null;if(updating)return;updating=true;
    try{
      fitTitlebar();if(!nav||!functions)return;
      const previous=toolbar.dataset.toolsMode||'full',available=toolbar.clientWidth;
      toolbar.dataset.spacing='normal';let required=measureFullWidth();
      if(required+(previous==='icons'?4:0)>available+.25){toolbar.dataset.spacing='tight';required=measureFullWidth();}
      toolbar.dataset.toolsMode=required+(previous==='icons'?4:0)<=available+.25?'full':'icons';
      toolbar.dataset.requiredFullWidth=String(Math.round(required*100)/100);
      const overflow=toolbar.dataset.toolsMode==='icons'&&functions.scrollWidth>functions.clientWidth+1;
      functions.dataset.overflow=String(overflow);functions.title=overflow?(window.CanvasI18n?.getState().applied?window.CanvasI18n.t('shell.toolOverflow'):'Прокрутите группу, чтобы увидеть остальные инструменты'):'';
    }finally{updating=false;}
  }
  function schedule(){if(frame===null)frame=requestAnimationFrame(update);}
  const observer=new ResizeObserver(schedule);for(const node of [toolbar,titlebarDrag,slots])if(node)observer.observe(node);
  const contentObserver=new MutationObserver(schedule);for(const node of [titlebarDrag,toolbar])contentObserver.observe(node,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['hidden','data-state','disabled','aria-selected']});
  const settingsObserver=new MutationObserver(schedule);settingsObserver.observe(document.documentElement,{attributes:true,attributeFilter:['style','data-ui-density','data-theme']});
  window.addEventListener('resize',schedule);window.addEventListener('codex:panel-layout-changed',schedule);document.fonts?.ready.then(schedule);document.fonts?.addEventListener('loadingdone',schedule);
  function closeMenus(except=null,returnFocus=false){for(const menu of toolbar.querySelectorAll('.toolbar-menu[open]'))if(menu!==except){menu.open=false;if(returnFocus)menu.querySelector(':scope>summary')?.focus();}}
  // Capture sees a canvas gesture even if its native handler stops bubbling.
  // It never prevents that gesture or a command inside the menu.
  document.addEventListener('pointerdown',event=>closeMenus(event.target.closest?.('.toolbar-menu')||null),true);
  document.addEventListener('keydown',event=>{if(event.key==='Escape'&&toolbar.querySelector('.toolbar-menu[open]')){closeMenus(null,true);event.preventDefault();event.stopPropagation();}},true);
  document.addEventListener('toggle',event=>{if(event.target.matches?.('.toolbar-menu[open]'))closeMenus(event.target);},true);
  toolbar.addEventListener('click',event=>{const command=event.target.closest?.('.toolbar-popover button,.toolbar-popover label');if(command)command.closest('details')?.removeAttribute('open');});
  functions?.addEventListener('wheel',event=>{if(functions.scrollWidth<=functions.clientWidth+1||event.ctrlKey)return;functions.scrollLeft+=Math.abs(event.deltaX)>Math.abs(event.deltaY)?event.deltaX:event.deltaY;event.preventDefault();},{passive:false});
  functions?.addEventListener('focusin',event=>{const button=event.target.closest('button');if(!button)return;const a=button.getBoundingClientRect(),b=functions.getBoundingClientRect();if(a.left<b.left)functions.scrollLeft-=b.left-a.left;if(a.right>b.right)functions.scrollLeft+=a.right-b.right;});
  nav?.addEventListener('keydown',event=>{if(!event.target.closest('[role=tab]')||!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;const tabs=[...nav.querySelectorAll('[role=tab]')].filter(n=>!n.hidden&&!n.disabled),at=tabs.indexOf(document.activeElement),index=event.key==='Home'?0:event.key==='End'?tabs.length-1:(at+(event.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length;tabs[index]?.focus();event.preventDefault();event.stopPropagation();});
  schedule();window.TopNavigation={schedule,update,measureFullWidth};
})();
