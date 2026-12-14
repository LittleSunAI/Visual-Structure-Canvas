'use strict';
(()=>{
 if(window.CanvasHelpCenter)return;
 const content=window.CanvasHelpContent,targets=window.CanvasHelpTargets;if(!content||!targets||!window.GuidedTour)throw Error('Help dependencies are not loaded');
 const names={shell:'Общие панели',ideas:'Мои идеи',realization:'Реализация',code:'Карта кода',architect:'Проработка идей',workflow:'Внедрение',checks:'Проверка проекта',testing:'Тестирование',cleanup:'Очистка',logging:'Логирование',content:'Наполнение',design:'UI-дизайн',autotests:'Автотесты',advisor:'Ассистент',center:'Центр управления',settings:'Настройки',chat:'Чат',reading:'Документы',help:'Помощь'};
 const tours={},storageKey='vsc-help-center-v2';let dialog,body,tabs,lastFocus=null,tab='about',lastRoute=null,currentArticle=null,search='',originContext='ideas',snapshot=null,allowNavigation=false,presentContext='',releaseContext=null,restoreGeneration=0,referenceRefresh=null;
 const bind=(node,key,options)=>{if(window.CanvasI18n?.getState().applied)window.CanvasI18n.bind(node,key,options);return node;};
 const text=(key,fallback,args={})=>window.CanvasI18n?.getState().applied?window.CanvasI18n.t(key,args):fallback;
 const el=(tag,cls,value,key,args)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(value!==undefined)n.textContent=value;if(key)bind(n,key,{args});return n;};
 const button=(label,run,key,cls,localeKey,args)=>{const b=el('button',cls);if(localeKey)b.append(el('span','canvas-help-control-label',label,localeKey,args));else b.textContent=label;b.type='button';if(key)b.dataset.helpControl=key;b.onclick=run;return b;};
 names.journal='Журнал';
 for(const [id,source]of Object.entries(names))Object.defineProperty(names,id,{enumerable:true,get:()=>text('help.chrome.context.'+id,source)});
 const localCenter=()=>document.documentElement.classList.contains('cc-window'),localJournal=()=>!!document.querySelector('.journal-app');
 function readUi(){try{const v=JSON.parse(localStorage.getItem(storageKey)||'{}');if(['about','learning','encyclopedia'].includes(v.tab))tab=v.tab;if(typeof v.route==='string')lastRoute=v.route;}catch{}}
 function saveUi(){try{localStorage.setItem(storageKey,JSON.stringify({version:2,tab,route:lastRoute}));}catch{}}
 function endPresentation(){const release=releaseContext;releaseContext=null;presentContext='';try{release?.();}catch{}}
 function sameBinding(b){return JSON.stringify(b)===JSON.stringify(targets.binding());}
 async function prepare(lesson,guard){
  if(!guard.isCurrent())return ()=>{};
  const c=lesson.context;
  if(presentContext!==c){endPresentation();
   if(allowNavigation&&targets.toolKinds[c]||allowNavigation&&['ideas','realization','code','architect'].includes(c)){
    if(!sameBinding(snapshot?.binding))throw Error('Выбранный проект изменился.');
    await window.CanvasHelpNavigation?.navigate(c,guard);if(snapshot)snapshot.manualSequence=window.CanvasHelpNavigation?.manualSequence?.();if(!guard.isCurrent())return ()=>{};
   }
   if(c==='settings'&&lesson.id!=='tour.settings.roles')releaseContext=window.CanvasHelpNavigation?.presentSettings?.()||null;
   if(c==='advisor')releaseContext=window.CanvasAssistantHelpPresentation?.()||null;
   if(c==='help'){mount();const was=dialog.open,oldTab=tab;selectTab(lesson.id.endsWith('.controls')?'learning':'about');if(!was)dialog.setAttribute('open','');releaseContext=()=>{if(!was)dialog.removeAttribute('open');selectTab(oldTab);};}
   presentContext=c;
  }
  if(!guard.isCurrent())return ()=>{};
  let waited=0;while(waited<5000&&targets.resolveLesson(lesson).status!=='ready'){
   if(!guard.isCurrent())return ()=>{};
   const hasAny=targets.roots(c).some(r=>r.querySelector?.('button:not(:disabled),select:not(:disabled),input:not(:disabled)'));if(hasAny||['shell','help','settings','reading','center'].includes(c))break;
   await new Promise(r=>setTimeout(r,60));waited+=60;
  }
  if(!guard.isCurrent())return ()=>{};
  if(c==='help'&&lesson.id.endsWith('.controls'))selectTab('learning');
  const dispose=targets.present(lesson.entryIds[0]);
  // Native panels can have a short opening transition. Resolve after their
  // visible presentation, rather than treating its first animation frame as absent.
  for(let attempt=0;attempt<10&&guard.isCurrent()&&targets.resolveLesson(lesson).status!=='ready';attempt++)await new Promise(resolve=>setTimeout(resolve,30));
  if(!guard.isCurrent()){dispose();return ()=>{};}return dispose;
 }
 const tour=window.GuidedTour.create({tours,storageKey:'vsc-help-tour-progress-v2',legacyStorageKey:'vsc-main-guided-tour-v1',contentVersion:content.version,owner:targets.binding,resolveContext:()=>`screen:${targets.activeContext()}`,
  translate:(key,args)=>window.CanvasI18n?.getState().applied?window.CanvasI18n.t(key,args):undefined,
  stepPresentation:step=>({groupTitle:names[step.lesson.context]||step.groupTitle,title:step.lesson.title,description:step.lesson.text}),
  onUnknownProgress:()=>open({tab:'learning'}),
  resolveTarget:step=>targets.resolveLesson(step.lesson),
  identity:(step,node)=>targets.identity(step.lesson.context,node,step.lesson.entryIds[0]),
  observeRoot:(step,node)=>{const e=targets.entries.get(step.lesson.entryIds[0]);const roots=targets.roots(step.lesson.context).filter(root=>root!==document&&(node?root.contains(node):e&&root.querySelector(e.selector)));return roots.find(root=>!roots.some(other=>other!==root&&root.contains(other)))||node?.closest('.toolbar,.window-titlebar')||node?.parentElement;},
  onArticle:step=>{const ids=step?.lesson?.entryIds||[],article=content.articles.find(a=>a.related.some(id=>ids.includes(id)));open({tab:'encyclopedia',article:article?.id});},
  canOpenHost:step=>step.lesson.context==='center'&&!localCenter()||step.lesson.context==='journal'&&!localJournal(),
  onHost:step=>step.lesson.context==='journal'?handoffJournal(step.lesson.id):handoffCenter(step.lesson.id),
  onClose:({restore})=>{endPresentation();const captured=snapshot,token=++restoreGeneration;snapshot=null;if(restore&&allowNavigation&&captured&&sameBinding(captured.binding))void Promise.resolve(window.CanvasHelpNavigation?.restore?.(captured)).catch(error=>{if(token===restoreGeneration)window.VscWorkspaceBridge?.toast?.('Не удалось вернуть прежний вид: '+error.message,'warning');});allowNavigation=false;}
 });
 function makeGroups(list){const groups=[];for(const l of list){let group=groups.at(-1);if(!group||group.id!==l.context){group={id:l.context,title:names[l.context]||l.context,steps:[]};groups.push(group);}group.steps.push({id:l.id,title:l.title,description:l.text,lesson:l,before:g=>prepare(l,g)});}return groups;}
 async function begin(mode,{topic=null,fromStart=false}={}){
  restoreGeneration++;if(tour.isActive())tour.close({restore:false});
  originContext=dialog?.open?originContext:targets.activeContext();
  if(mode==='center'&&!localCenter())return handoffCenter();if(mode==='journal'&&!localJournal())return handoffJournal(topic);
  const c=mode==='screen'?originContext:mode;
  const list=topic?content.lessons.filter(l=>l.id===topic):mode==='all'?content.lessons:content.lessons.filter(l=>l.context===c);
  const key=topic?`group:${topic}`:mode==='all'?'all:program':`screen:${c}`;tours[key]=makeGroups(list);
  lastRoute=key;saveUi();snapshot={...(window.CanvasHelpNavigation?.capture?.()||{}),binding:targets.binding()};allowNavigation=mode==='all';endPresentation();close({focus:false});
  if(!list.length){open({tab:'learning'});return false;}
  return tour.start(key,{mode:topic?'group':mode==='all'?'all':'screen',fromStart});
 }
 function mount(){if(dialog)return;readUi();dialog=el('dialog','canvas-help-center');dialog.setAttribute('aria-labelledby','canvasHelpTitle');const shell=el('div','canvas-help-shell'),head=el('header','canvas-help-head'),title=el('h2','',content.messages['help.title'],'help.locale.messages.help.title');title.id='canvasHelpTitle';const version=el('span','canvas-help-version','Visual Structure Canvas');head.append(title,version,button('×',()=>close(),'close'));head.lastChild.setAttribute('aria-label','Закрыть помощь');bind(head.lastChild,'help.chrome.close',{attribute:'aria-label'});tabs=el('nav','canvas-help-tabs');tabs.setAttribute('role','tablist');tabs.setAttribute('aria-label','Разделы помощи');bind(tabs,'help.chrome.tabs',{attribute:'aria-label'});for(const [key,name]of [['about','О программе'],['learning','Обучение'],['encyclopedia','Энциклопедия']]){const b=button(name,()=>selectTab(key),key,undefined,'help.locale.messages.help.'+({about:'aboutTab',learning:'learningTab',encyclopedia:'encyclopediaTab'}[key]));b.dataset.tab=key;b.setAttribute('role','tab');tabs.append(b);}body=el('div','canvas-help-body');body.setAttribute('role','tabpanel');shell.append(head,tabs,body);dialog.append(shell);document.body.append(dialog);
  tabs.addEventListener('keydown',e=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;const choices=[...tabs.children],i=choices.indexOf(e.target);if(i<0)return;e.preventDefault();const at=e.key==='Home'?0:e.key==='End'?choices.length-1:(i+(e.key==='ArrowRight'?1:-1)+choices.length)%choices.length;selectTab(choices[at].dataset.tab);choices[at].focus();});
  dialog.addEventListener('cancel',e=>{e.preventDefault();close();});dialog.addEventListener('click',e=>{if(e.target===dialog){const r=dialog.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)close();}});
  void Promise.resolve(window.desktopAPI?.release?.info?.()).then(info=>{if(info)version.textContent=`${info.version} · ${info.build}`;}).catch(()=>{});
 }
 function selectTab(value){tab=['about','learning','encyclopedia'].includes(value)?value:'about';saveUi();for(const b of tabs.children){b.setAttribute('aria-selected',String(b.dataset.tab===tab));b.tabIndex=b.dataset.tab===tab?0:-1;}render();}
 function render(){referenceRefresh=null;body.replaceChildren();body.scrollTop=0;if(tab==='about')renderAbout();else if(tab==='learning')renderLearning();else renderReference();}
 function renderAbout(){
  const page=el('div','canvas-help-story'),hero=el('header','canvas-help-hero');hero.append(el('p','canvas-help-eyebrow','VISUAL STRUCTURE CANVAS'),el('h3','','От идеи — к работающему проекту','help.chrome.hero'),el('p','canvas-help-lead','Идеи, документы, код и задачи — в одном рабочем пространстве.','help.chrome.lead'));
  const illustration=el('figure','canvas-help-hero-image'),picture=el('img');picture.src=new URL('assets/help/about-journey-v1.png',document.baseURI).href;picture.alt='Связанные идеи и материалы переходят в документы, код и проверенный результат.';bind(picture,'help.chrome.imageAlt',{attribute:'alt'});illustration.append(picture);hero.append(illustration);page.append(hero);
  const sections=[
   ['01','Соберите замысел','Начните с того, что важно сохранить.',content.about[1].text,['Капсулы и связи','Группы и шаблоны','Проработка идеи']],
   ['02','Превратите решение в результат','Документы, выполнение и проверки связаны, но у каждого этапа своё назначение.',content.about[2].text,['План внедрения','Выполнение по шагам','Финальные проверки']],
   ['03','Выберите инструмент под задачу','От структуры кода до внешнего вида интерфейса.',content.about[3].text,['Карта кода','Проверка и тестирование','Очистка и логирование','Наполнение и UI-дизайн','Автотесты']],
   ['04','Держите работу в поле зрения','Ассистент рядом, состояние проекта — перед вами.',content.about[4].text,['Обсуждение и поручения','Голосовое общение','Центр управления']]
  ];
  for(const [number,title,lead,text,labels]of sections){const section=el('section','canvas-help-story-section'),n=el('span','canvas-help-story-number',number),copy=el('div','canvas-help-story-copy');const index=Number(number);copy.append(el('h3','',title,'help.chrome.story.'+index+'.title'),el('p','canvas-help-story-subtitle',lead,'help.chrome.story.'+index+'.lead'),el('p','',text,'help.locale.about.'+index+'.text'));const keywords=el('p','canvas-help-story-keywords',labels.join('  ·  '),'help.chrome.story.'+Number(number)+'.keywords');copy.append(keywords);section.append(n,copy);page.append(section);}
  body.append(page);
 }
 function savedRoute(){const progress=tour.readProgress(),entries=Object.entries(progress.contexts).filter(([,p])=>typeof p?.lastStepId==='string');return entries.find(([key])=>key===lastRoute)||entries.sort((a,b)=>String(b[1].updatedAt||'').localeCompare(String(a[1].updatedAt||'')))[0]||null;}
 function continueSaved(){const saved=savedRoute();if(!saved)return;const [key]=saved;if(key==='all:program')return begin('all');if(key.startsWith('screen:'))return begin(key.slice(7));if(key.startsWith('group:')){const id=key.slice(6),lesson=content.lessons.find(l=>l.id===id);if(lesson)return begin(lesson.context,{topic:id});}return open({tab:'learning'});}
 function renderLearning(){body.append(el('h3','','Знакомство с интерфейсом','help.chrome.learningTitle'),el('p','canvas-help-intro','Начните с общих панелей, пройдите текущий экран или выберите отдельную тему. Обучение показывает элементы без запуска рабочих команд.','help.chrome.learningIntro'));
  const actions=el('div','canvas-help-route-actions');actions.append(button('Вся программа',()=>begin('all',{fromStart:true}),'all','primary','help.locale.messages.tour.all'),button(`Текущий экран: ${names[originContext]||'Рабочая область'}`,()=>begin('screen',{fromStart:true}),'screen',undefined,'help.chrome.currentScreen',()=>({context:names[originContext]||text('help.chrome.workspace','Рабочая область')})),button('Продолжить',continueSaved,'continue',undefined,'help.locale.messages.tour.continue'));actions.querySelector('[data-help-control=continue]').disabled=!savedRoute();body.append(actions);
  const progress=tour.readProgress();if(progress.migration?.unresolved?.length)body.append(el('p','canvas-help-intro','Обучение обновлено. Часть прежних шагов изменилась: выберите нужную тему заново. Выполненными они не отмечены.','help.chrome.migrated'));for(const context of content.routeOrder){const rows=content.lessons.filter(l=>l.context===context);if(!rows.length)continue;if(localCenter()&&!['center','help'].includes(context)||localJournal()&&!['journal','help'].includes(context))continue;
   const section=el('details'),summary=el('summary','',names[context]||context,'help.chrome.context.'+context);section.open=context===originContext;const list=el('div','canvas-help-topics');rows.forEach(l=>{const b=button(l.title,()=>context==='center'&&!localCenter()?handoffCenter(l.id):begin(context,{topic:l.id,fromStart:true}),null,'canvas-help-topic','help.chrome.value',()=>({value:l.title})),saved=progress.contexts[`group:${l.id}`];if(saved?.visited?.[l.id])b.append(el('small','','Просмотрено','help.chrome.viewed'));list.append(b);});section.append(summary,list);body.append(section);}
 }
 function renderReference(){const shell=el('div','canvas-help-reference'),index=el('aside','canvas-help-index'),input=el('input','canvas-help-search'),list=el('div'),article=el('article','canvas-help-article');input.type='search';input.placeholder=content.messages['help.searchPlaceholder'];input.setAttribute('aria-label','Поиск по энциклопедии');input.dataset.helpControl='search';input.value=search;index.append(input,list);shell.append(index,article);body.append(shell);
  const refresh=()=>{const locale=window.CanvasI18n?.getState().applied?.locale||'ru',q=search.trim().toLocaleLowerCase(locale);const results=content.articles.filter(a=>[a.id,a.title,...a.aliases,...a.paragraphs].join(' ').toLocaleLowerCase(locale).includes(q));list.replaceChildren();if(!results.length){currentArticle=null;article.replaceChildren(el('h3','',content.messages['help.noResultsTitle']),el('p','',content.messages['help.noResultsBody']));return;}if(!results.some(a=>a.id===currentArticle))currentArticle=results[0].id;for(const a of results){const b=button(a.title,()=>{currentArticle=a.id;refresh();});b.setAttribute('aria-pressed',String(a.id===currentArticle));list.append(b);}const a=results.find(a=>a.id===currentArticle);article.replaceChildren(el('h3','',a.title),...a.paragraphs.map(p=>el('p','',p)));const links=el('div','canvas-help-related');for(const ref of a.related){const entry=targets.entries.get(ref),lesson=content.lessons.find(l=>l.entryIds.includes(ref));if(entry&&lesson)links.append(button('Показать: '+entry.label,()=>begin(lesson.context,{topic:lesson.id,fromStart:true}),undefined,undefined,'help.chrome.show',()=>({label:entry.label})));}article.append(links);};input.oninput=()=>{search=input.value;refresh();};referenceRefresh=refresh;bind(input,'help.locale.messages.help.searchPlaceholder',{attribute:'placeholder'});bind(input,'help.chrome.search',{attribute:'aria-label'});refresh();
 }
 function open(options={}){mount();if(tour.isActive())tour.close({restore:false});originContext=targets.activeContext();lastFocus=document.activeElement;if(options.article){currentArticle=options.article;search='';}if(options.tab)tab=options.tab;selectTab(tab);if(!dialog.open)dialog.showModal();tabs.querySelector('[aria-selected=true]')?.focus();window.CanvasDetailedHelp?.hide();return true;}
 function close({focus=true}={}){if(dialog?.open)dialog.close();if(focus&&lastFocus?.isConnected)lastFocus.focus?.({preventScroll:true});}
 async function handoffCenter(topic){close();try{localStorage.setItem('vsc-help-center-handoff',JSON.stringify({at:Date.now(),topic:topic||null}));await window.desktopAPI?.tasks?.openCenter?.({mode:'global-control-center'});}catch(error){open({tab:'encyclopedia',article:'center'});}}
 async function handoffJournal(topic){close();try{localStorage.setItem('vsc-help-journal-handoff',JSON.stringify({at:Date.now(),topic:topic||null}));await window.desktopAPI?.journal?.openWindow?.({source:'canvas'});}catch(error){open({tab:'encyclopedia',article:'journal'});}}
 window.CanvasHelpCenter=Object.freeze({open,close,begin,tour,selectTab});
 const unsubscribeLocale=window.CanvasI18n?.subscribe(()=>{if(dialog?.open&&tab==='encyclopedia')referenceRefresh?.();tour.relabel?.();});
 const unsubscribeOwner=window.desktopAPI?.contextMenu?.onOwnerChanged?.(()=>{tour.close({restore:false});window.CanvasDetailedHelp?.hide();close({focus:false});});
 window.addEventListener('keydown',event=>{if(event.key!=='Escape')return;if(tour.isActive()){event.preventDefault();event.stopImmediatePropagation();tour.close();return;}if(window.CanvasDetailedHelp?.current()){event.preventDefault();event.stopImmediatePropagation();window.CanvasDetailedHelp.hide();return;}if(dialog?.open){event.preventDefault();event.stopImmediatePropagation();close();}},true);
 const main=document.getElementById('guidedTourHelp');if(main)main.addEventListener('click',()=>open());
 const inlineContexts=new Set(['file-preview','journal','settings']);
 for(const control of document.querySelectorAll('[data-guided-tour-context]')){
  const context=control.dataset.guidedTourContext;
  if(inlineContexts.has(context)){
   window.CanvasI18n?.bind(control,'help.chrome.inline.'+context+'.title',{attribute:'title'});
   window.CanvasI18n?.bind(control,'help.chrome.inline.'+context+'.aria',{attribute:'aria-label'});
  }
  control.addEventListener('click',()=>open({tab:'learning'}));
 }
 if(localCenter()){const b=button('?',()=>open({tab:'learning'}),null,'canvas-help-local-trigger');b.setAttribute('aria-label','Помощь по Центру управления');document.body.append(b);window.CanvasI18n?.bind(b,'help.chrome.inline.center.local',{attribute:'aria-label'});try{const h=JSON.parse(localStorage.getItem('vsc-help-center-handoff')||'null');localStorage.removeItem('vsc-help-center-handoff');if(h&&Date.now()-h.at<15000){open({tab:'learning'});}}catch{}}
 if(localJournal()){const b=button('?',()=>open({tab:'learning'}),null,'canvas-help-local-trigger');b.setAttribute('aria-label','Помощь по журналу');document.body.append(b);window.CanvasI18n?.bind(b,'help.chrome.inline.journal.local',{attribute:'aria-label'});try{const h=JSON.parse(localStorage.getItem('vsc-help-journal-handoff')||'null');localStorage.removeItem('vsc-help-journal-handoff');if(h&&Date.now()-h.at<15000)open({tab:'learning'});}catch{}}
 window.addEventListener('beforeunload',()=>{unsubscribeLocale?.();unsubscribeOwner?.();tour.destroy();endPresentation();dialog?.remove();},{once:true});
})();
