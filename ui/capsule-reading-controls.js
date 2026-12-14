/* Reading controls belong to the view; they never change capsule document bytes. */
window.CapsuleReadingControls=(()=>{
  const preferences=new Map();
  const get=id=>{
    const technical=capsuleReaderState?.systemNode&&capsuleReaderState.capsuleId===id?capsuleReaderState:null;
    const key=JSON.stringify([technical?.projectId||activeProjectPath||null,technical?"implementation":"ideas",id,technical?.documentId||null,technical?.expectedSha256||null]);
    if(!preferences.has(key))preferences.set(key,{readerSize:12,brightness:90,query:"",match:0,readerMode:"full"});
    return preferences.get(key);
  };
  const searchHtml=()=>`<div class="capsule-reading-search" hidden><input type="search" placeholder="Найти заголовок" aria-label="Найти заголовок"><div><output aria-live="polite">0 / 0</output><button data-reading-action="previous-match" aria-label="Предыдущее совпадение">↑</button><button data-reading-action="next-match" aria-label="Следующее совпадение">↓</button><button data-reading-action="close-search" aria-label="Закрыть поиск">×</button></div></div>`;
  function toolsHtml(id){return `<aside class="capsule-reading-tools capsule-outline-tools" data-reading-capsule="${id}" aria-label="Поиск по оглавлению">
    <div class="capsule-reading-rail"><button data-reading-action="search" title="Поиск по заголовкам" aria-label="Поиск по заголовкам"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5"/><path d="m13 13 4 4"/></svg></button></div>${searchHtml()}</aside>`;}
  function readerToolsHtml(id){return `<aside class="capsule-reading-tools" data-reading-capsule="${id}" aria-label="Чтение документа">
    <div class="capsule-reading-rail"><div class="capsule-reading-pair" role="group" aria-label="Размер текста"><button data-reading-action="font-up" title="Увеличить текст" aria-label="Увеличить текст">A+</button><button data-reading-action="font-down" title="Уменьшить текст" aria-label="Уменьшить текст">A−</button></div>
    <div class="capsule-reading-pair" role="group" aria-label="Яркость текста"><button data-reading-action="brighter" title="Ярче текст" aria-label="Ярче текст">☼+</button><button data-reading-action="dimmer" title="Приглушить текст" aria-label="Приглушить текст">☼−</button></div>
    <button data-reading-action="outline" title="Показать только заголовки" aria-label="Показать только заголовки" aria-pressed="false"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 5h12M4 10h9M4 15h11"/></svg></button>
    <button data-reading-action="search" title="Поиск в документе" aria-label="Поиск в документе"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5"/><path d="m13 13 4 4"/></svg></button></div>${searchHtml()}</aside>`;}
  function shellFor(id){return canvas.querySelector(`[data-capsule-document="${CSS.escape(id)}"]`);}
  function apply(id){
    const p=get(id),technical=capsuleReaderState?.systemNode&&capsuleReaderState.capsuleId===id,
      shell=technical?null:shellFor(id),reader=capsuleReaderState?.capsuleId===id?capsuleReaderScroll:null;
    if(shell)shell.style.setProperty("--reading-brightness",`${p.brightness}%`);
    if(reader){const size=`${p.readerSize}px`,changed=reader.style.getPropertyValue("--reading-size")!==size,content=reader.querySelector(".capsule-document-content"),outlineMode=p.readerMode==="outline";reader.style.setProperty("--reading-size",size);reader.style.setProperty("--reading-brightness",`${p.brightness}%`);if(changed)window.SafeMarkdown?.fitTables(reader,{layout:"document"});content?.classList.toggle("capsule-document-outline-mode",outlineMode);for(const heading of content?.querySelectorAll("h1,h2,h3,h4")||[]){if(outlineMode){heading.tabIndex=0;heading.setAttribute("role","button");heading.setAttribute("aria-label",`Открыть раздел: ${heading.dataset.sectionTitle||heading.textContent.trim()}`);}else{heading.removeAttribute("tabindex");heading.removeAttribute("role");heading.removeAttribute("aria-label");}}}
    for(const dock of document.querySelectorAll(`[data-reading-capsule="${CSS.escape(id)}"]`)){
      if(technical&&!dock.hasAttribute('data-reading-modal'))continue;
      const modal=dock.hasAttribute('data-reading-modal'),size=p.readerSize;
      for(const [action,disabled] of [["font-up",size>=22],["font-down",size<=8],["brighter",p.brightness>=100],["dimmer",p.brightness<=45]]){const button=dock.querySelector(`[data-reading-action="${action}"]`);if(button)button.disabled=disabled;}
      const outline=dock.querySelector('[data-reading-action="outline"]');if(outline){outline.setAttribute("aria-pressed",String(p.readerMode==="outline"));outline.title=p.readerMode==="outline"?"Показать полный документ":"Показать только заголовки";outline.setAttribute("aria-label",outline.title);}
    }
    for(const dock of document.querySelectorAll(`[data-reading-capsule="${CSS.escape(id)}"]`))window.CanvasCapsuleLocale?.reading(dock);
    if(reader)window.CanvasCapsuleLocale?.reading(reader);
  }
  function visibleBounds(){
    const r=viewport.getBoundingClientRect(),left=document.getElementById('leftDivider')?.getBoundingClientRect(),right=document.getElementById('rightDivider')?.getBoundingClientRect();
    const x=left?.width?Math.max(r.left,left.right):r.left,end=right?.width?Math.min(r.right,right.left):r.right;
    return {left:x,right:end,top:r.top,bottom:r.bottom,width:end-x,height:r.height};
  }
  function position(){
    const bounds=visibleBounds(),z=state.canvas.zoom;
    if(capsuleReaderModal.classList.contains('show'))positionReader();
    for(const dock of canvas.querySelectorAll('.capsule-reading-tools')){
      const shell=shellFor(dock.dataset.readingCapsule);if(!shell)continue;
      const r=shell.getBoundingClientRect(),n=dock.parentElement.getBoundingClientRect(),railHeight=dock.querySelector('.capsule-reading-rail')?.offsetHeight||190,visibleTop=Math.max(r.top,bounds.top+12),visibleBottom=Math.min(r.bottom,bounds.bottom-12),visibleCenter=(visibleTop+visibleBottom)/2;
      const top=Math.max(bounds.top+12,Math.min(bounds.bottom-railHeight-12,visibleCenter-railHeight/2));
      dock.hidden=r.bottom<bounds.top+40||r.top>bounds.bottom||r.right<bounds.left||r.left>bounds.right;
      const search=dock.querySelector(".capsule-reading-search");search.style.left=r.right+310>bounds.right?"auto":"51px";search.style.right=r.right+310>bounds.right?"51px":"auto";
      dock.style.left=`${(r.right-n.left+10)/z}px`;dock.style.top=`${(top-n.top)/z}px`;dock.style.transform=`scale(${1/z})`;
    }
  }
  function search(id,{rebuild=true,delta=0,dock=null}={}){
    dock=dock||canvas.querySelector(`[data-reading-capsule="${CSS.escape(id)}"]`);const modal=dock?.hasAttribute("data-reading-modal"),shell=modal?capsuleReaderScroll:shellFor(id),content=shell?.querySelector(".capsule-document-content");if(!content||!dock)return;
    const p=modal?(get(id).readerSearch??={query:"",match:0}):get(id),scroll=modal?capsuleReaderScroll:shell.querySelector(".capsule-document-scroll");
    if(rebuild){
      for(const mark of content.querySelectorAll('mark.capsule-reading-match'))mark.replaceWith(document.createTextNode(mark.textContent));content.normalize();p.match=0;
      const query=p.query.toLocaleLowerCase('ru-RU');
      if(query){
        const walker=document.createTreeWalker(content,NodeFilter.SHOW_TEXT,{acceptNode:n=>n.parentElement.closest('.capsule-document-heading-toggle')?NodeFilter.FILTER_REJECT:NodeFilter.FILTER_ACCEPT}),texts=[];
        while(walker.nextNode())texts.push(walker.currentNode);
        for(const text of texts){const source=text.textContent,lower=source.toLocaleLowerCase('ru-RU');let start=0,found=lower.indexOf(query);if(found<0)continue;const fragment=document.createDocumentFragment();while(found>=0){fragment.append(document.createTextNode(source.slice(start,found)));const mark=document.createElement('mark');mark.className='capsule-reading-match';mark.textContent=source.slice(found,found+query.length);fragment.append(mark);start=found+query.length;found=lower.indexOf(query,start);}fragment.append(document.createTextNode(source.slice(start)));text.replaceWith(fragment);}
      }
    }
    const matches=[...content.querySelectorAll('.capsule-reading-match')];p.match=matches.length?(p.match+delta+matches.length)%matches.length:0;
    matches.forEach((mark,i)=>mark.classList.toggle('current',i===p.match));dock.querySelector('output').dataset.readingNoMatches=String(Boolean(p.query&&!matches.length));dock.querySelector('output').textContent=p.query?(matches.length?`${p.match+1} / ${matches.length}`:'Не найдено'):'0 / 0';
    window.CanvasCapsuleLocale?.reading(dock);
    for(const action of ['previous-match','next-match'])dock.querySelector(`[data-reading-action="${action}"]`).disabled=!matches.length;
    const target=matches[p.match];if(target){
      // Reveal only the sections containing this match, including their parent sections.
      if(modal){const view=capsuleDocumentState(id),elements=[...content.children],block=target.closest('.capsule-document-content > *'),index=elements.indexOf(block);let level=7;for(let i=index;i>=0;i--){const el=elements[i],depth=/^H[23]$/.test(el.tagName)?Number(el.tagName[1]):7;if(depth<level){view.collapsed.delete(el.dataset.sectionKey);level=depth;}}applyCapsuleDocumentCollapsed(content,view);}
      scroll.scrollTop+=(target.getBoundingClientRect().top-scroll.getBoundingClientRect().top)/(modal?1:state.canvas.zoom)-scroll.clientHeight*.35;
    }
  }
  function hydrate(id){apply(id);const dock=canvas.querySelector(`[data-reading-capsule="${CSS.escape(id)}"]`),p=get(id);if(dock&&p.query){dock.querySelector('input').value=p.query;dock.querySelector('.capsule-reading-search').hidden=false;search(id);}position();}
  document.addEventListener('click',event=>{
    const dock=event.target.closest('.capsule-reading-tools'),action=event.target.closest('[data-reading-action]')?.dataset.readingAction;if(!dock||!action)return;
    event.stopPropagation();const id=dock.dataset.readingCapsule,p=get(id),modal=dock.hasAttribute("data-reading-modal"),searchState=modal?(p.readerSearch??={query:"",match:0}):p;
    if(action==='font-up')p.readerSize=Math.min(22,p.readerSize+1);if(action==='font-down')p.readerSize=Math.max(8,p.readerSize-1);
    if(action==='brighter')p.brightness=Math.min(100,p.brightness+5);if(action==='dimmer')p.brightness=Math.max(45,p.brightness-5);
    if(action==='outline')p.readerMode=p.readerMode==="outline"?"full":"outline";
    if(action==='edit-document'){editCapsuleReaderDocument();return;}
    if(action==='reader')openCapsuleReader(id,capsuleDocumentState(id).documentId);
    if(action==='search'){position();dock.querySelector('.capsule-reading-search').hidden=false;dock.querySelector('input').focus({preventScroll:true});}
    if(action==='close-search'){searchState.query='';dock.querySelector('input').value='';dock.querySelector('.capsule-reading-search').hidden=true;search(id,{dock});dock.querySelector('[data-reading-action="search"]').focus({preventScroll:true});}
    if(action==='previous-match'||action==='next-match')search(id,{dock,rebuild:false,delta:action==='next-match'?1:-1});
    apply(id);
  });
  document.addEventListener('input',event=>{const dock=event.target.closest('.capsule-reading-tools');if(!dock||event.target.tagName!=='INPUT')return;const id=dock.dataset.readingCapsule;const p=dock.hasAttribute('data-reading-modal')?(get(id).readerSearch??={query:'',match:0}):get(id);p.query=event.target.value.trim();search(id,{dock});});
  document.addEventListener('keydown',event=>{const dock=event.target.closest('.capsule-reading-tools');if(!dock)return;event.stopPropagation();if(event.key==='Enter'){event.preventDefault();search(dock.dataset.readingCapsule,{dock,rebuild:false,delta:event.shiftKey?-1:1});}if(event.key==='Escape')dock.querySelector('[data-reading-action="close-search"]').click();});
  window.addEventListener('resize',()=>position());
  function scrollDocument(event){
    const scroll=event.target.closest?.('.capsule-document-scroll,.capsule-reader-scroll');if(!scroll)return false;
    event.preventDefault();event.stopPropagation();
    const unit=event.deltaMode===1?16:event.deltaMode===2?scroll.clientHeight:1;
    const x=(event.deltaX||0)*unit,y=(event.deltaY||0)*unit,block=event.target.closest('pre,.markdown-table-wrap');
    if((x||event.shiftKey)&&block&&block.scrollWidth>block.clientWidth)block.scrollLeft+=x||(event.shiftKey?y:0);
    if(!event.shiftKey)scroll.scrollTop+=y;
    return true;
  }
  document.addEventListener('wheel',event=>{if(event.target.closest?.('.capsule-reader-scroll'))scrollDocument(event);},{passive:false});
  document.addEventListener('keydown',event=>{
    if(event.key!=='Escape'||!capsuleReaderModal.classList.contains('show'))return;
    event.preventDefault();event.stopImmediatePropagation();
    const search=capsuleReaderModal.querySelector('.capsule-reading-search:not([hidden])');
    if(search)search.querySelector('[data-reading-action="close-search"]').click();else if(!cancelCapsuleReaderEdit())closeCapsuleReader();
  },true);
  function positionReader(){
    const bounds=visibleBounds(),width=Math.min(860,Math.max(260,bounds.width-24));
    capsuleReaderModal.style.width=`${width}px`;capsuleReaderModal.style.left=`${bounds.left+(bounds.width-width)/2}px`;capsuleReaderModal.style.right='auto';capsuleReaderModal.style.top=`${bounds.top+12}px`;
  }
  function openReaderSection(id,sectionKey){
    if(!id||!sectionKey||capsuleReaderState?.capsuleId!==id||capsuleReaderState.editing)return;
    const p=get(id);p.readerMode="full";apply(id);
    const content=capsuleReaderScroll.querySelector(".capsule-document-content");
    const headings=[...content?.querySelectorAll("h1,h2,h3,h4")||[]];
    const index=headings.findIndex(item=>item.dataset.sectionKey===sectionKey);
    if(index<0)return;
    const target=headings[index],view=capsuleDocumentState(id);
    let level=Number(target.tagName[1]);
    for(let i=index-1;i>=0;i--){const previous=headings[i],depth=Number(previous.tagName[1]);if(depth<level){if(depth>=2)view.collapsed.delete(previous.dataset.sectionKey);level=depth;if(depth===1)break;}}
    applyCapsuleDocumentCollapsed(content,view);
    capsuleReaderScroll.querySelectorAll(".capsule-reader-section-target").forEach(item=>item.classList.remove("capsule-reader-section-target"));
    target.classList.add("capsule-reader-section-target");
    requestAnimationFrame(()=>{const top=Math.max(0,capsuleReaderScroll.scrollTop+target.getBoundingClientRect().top-capsuleReaderScroll.getBoundingClientRect().top-18);capsuleReaderScroll.scrollTo(0,top);});
  }
  function hydrateReader(id){
    const settings=document.getElementById('capsuleReaderSettings');
    settings.innerHTML=readerToolsHtml(id).replace('class="capsule-reading-tools"','class="capsule-reading-tools capsule-reader-settings" data-reading-modal');
    if(!capsuleReaderState?.systemNode){const edit=document.createElement('button');edit.type='button';edit.dataset.readingAction='edit-document';edit.title='Редактировать документ';edit.setAttribute('aria-label','Редактировать документ');edit.innerHTML='<svg viewBox="0 0 20 20" aria-hidden="true"><path d="m4 14.5-.5 3 3-.5L16 7.5 12.5 4zM11.5 5l3.5 3.5"/></svg>';settings.querySelector('.capsule-reading-rail')?.append(edit);}
    const p=get(id);p.readerSearch={query:'',match:0};apply(id);
    positionReader();
  }
  return {toolsHtml,hydrate,position,apply,visibleBounds,hydrateReader,scrollDocument,openReaderSection};
})();
