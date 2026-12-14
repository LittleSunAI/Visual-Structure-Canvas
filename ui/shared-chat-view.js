"use strict";
((global)=>{
  if(global.SharedChatView)return;
  const tr=(key,fallback,args={})=>global.CanvasI18n?.getState().applied?global.CanvasI18n.t('chat.'+key,args):fallback;
  const views=new WeakMap(),roots=new WeakMap(),historyMarkup=new WeakMap();
  // Compare source markup, before message decorators add handles to the DOM.
  function renderHistory(target,markup){if(historyMarkup.get(target)===markup)return false;target.innerHTML=markup;historyMarkup.set(target,markup);return true;}
  const symbols={continue:'<path d="m9 5 10 7-10 7z"/>',pause:'<path d="M8 5v14M16 5v14"/>',interrupt:'<rect x="6" y="6" width="12" height="12" rx="1"/>',library:'<rect x="3" y="4" width="4" height="16" rx="1"/><rect x="10" y="4" width="4" height="16" rx="1"/><path d="m17 5 3-1 3 15-3 1z"/>'};
  function element(tag,className){const node=document.createElement(tag);node.className=className;return node;}
  function iconButton(kind,title){const node=element('button','shared-chat-icon');node.type='button';node.title=title;node.setAttribute('aria-label',title);node.innerHTML=`<svg viewBox="0 0 24 24" aria-hidden="true">${symbols[kind]}</svg>`;return node;}
  const nodes=value=>(Array.isArray(value)?value:[value]).filter(Boolean);
  function place(parent,items){const next=nodes(items);if(next.length===parent.children.length&&next.every((node,i)=>parent.children[i]===node))return;parent.replaceChildren(...next);}
  const overlayStyles=new WeakMap();
  function closeOverlay(node){
    if(node.matches?.(':popover-open'))node.hidePopover();
    if(overlayStyles.has(node)){node.removeAttribute('popover');for(const [name,value]of overlayStyles.get(node))node.style[name]=value;overlayStyles.delete(node);}
  }
  function openOverlay(node,anchor){
    if(typeof node.showPopover!=='function')return;
    if(!overlayStyles.has(node))overlayStyles.set(node,['position','inset','left','top','bottom','right','maxHeight','maxWidth'].map(name=>[name,node.style[name]]));
    node.setAttribute('popover','manual');node.style.position='fixed';node.style.inset='auto';node.style.maxHeight=Math.min(360,global.innerHeight-16)+'px';
    const owner=anchor.closest('.shared-chat-composer')?.getBoundingClientRect();
    if(owner&&node.classList.contains('shared-chat-quick-settings-body'))node.style.maxWidth=Math.min(640,global.innerWidth-16,Math.max(0,owner.width-8))+'px';
    if(!node.matches(':popover-open'))node.showPopover();
    const a=anchor.getBoundingClientRect(),b=node.getBoundingClientRect();
    const fitsOwner=owner&&b.width<=owner.width-8;
    const leftEdge=fitsOwner?Math.max(8,owner.left+4):8;
    const rightEdge=fitsOwner?Math.min(global.innerWidth-8,owner.right-4):global.innerWidth-8;
    node.style.left=Math.max(leftEdge,Math.min(a.left,rightEdge-b.width))+'px';
    node.style.top=Math.max(8,Math.min(a.top-b.height-6,global.innerHeight-b.height-8))+'px';
  }
  function mount(options){
    const {form,input,key=''}=options;if(!form||!input)throw Error('Shared chat requires its native composer and input.');
    if(options.root&&roots.get(options.root)?.form!==form)roots.get(options.root)?.destroy();
    let view=views.get(form);
    if(view&&view.key!==key){view.destroy();view=null;}
    if(!view){
      const top=element('div','shared-chat-top'),controls=element('div','shared-chat-group shared-chat-execution'),roles=element('div','shared-chat-group shared-chat-roles'),actions=element('div','shared-chat-group shared-chat-actions'),context=element('div','shared-chat-context'),body=element('div','shared-chat-body'),inputSlot=element('div','shared-chat-input'),rail=element('div','shared-chat-rail'),tools=element('div','shared-chat-tools'),submit=element('div','shared-chat-submit'),voiceExtras=element('div','shared-chat-voice-extras'),footer=element('div','shared-chat-footer'),footerLeft=element('div','shared-chat-footer-left'),information=element('div','shared-chat-information'),library=element('div','shared-chat-library');
      const unavailableAttach=iconButton('library','Прикрепление материалов пока недоступно в этом разговоре');unavailableAttach.disabled=true;unavailableAttach.classList.add('shared-chat-attach');
      const quickSettings=element('details','shared-chat-quick-settings'),quickSettingsTitle=element('summary',''),quickSettingsBody=element('div','shared-chat-quick-settings-body');quickSettingsTitle.textContent='Настройки ▾';quickSettingsTitle.title='Настройки чата';quickSettingsTitle.setAttribute('aria-label','Настройки чата');quickSettings.append(quickSettingsTitle,quickSettingsBody);
      const utilities=element('div','shared-chat-group shared-chat-utilities'),rolePicker=element('button','shared-chat-role-picker');rolePicker.type='button';rolePicker.hidden=true;rolePicker.setAttribute('aria-label','Выбрать чат участника');rolePicker.setAttribute('aria-haspopup','menu');rolePicker.setAttribute('aria-expanded','false');
      const codeSummary=element('span','shared-chat-code-summary'),limitSummary=element('button','shared-chat-limit-summary');codeSummary.textContent='Код · нет данных';limitSummary.type='button';limitSummary.textContent='Лимиты ▾';limitSummary.title='Лимиты текущего аккаунта';
      const nativeNavigation=element('select','shared-chat-task-selector'),singleRole=element('span','shared-chat-role-label');
      nativeNavigation.addEventListener('change',()=>optionsNow.navigation?.onSelect?.(nativeNavigation.value));
      const limitsPopup=element('div','shared-chat-library shared-chat-limits');limitsPopup.hidden=true;limitsPopup.setAttribute('role','dialog');limitsPopup.setAttribute('aria-label','Лимиты Codex');
      const resizeHandle=element('div','shared-chat-input-resize');resizeHandle.setAttribute('role','separator');resizeHandle.setAttribute('aria-orientation','horizontal');resizeHandle.setAttribute('aria-label','Изменить высоту поля ввода');resizeHandle.title='Потяните вверх или вниз, чтобы изменить высоту ввода';resizeHandle.tabIndex=0;
      const libraryButton=iconButton('library','Библиотека прикреплённых файлов');libraryButton.dataset.sharedChatLibrary='';libraryButton.setAttribute('aria-expanded','false');libraryButton.setAttribute('aria-haspopup','dialog');library.hidden=true;library.setAttribute('role','dialog');library.setAttribute('aria-label','Библиотека прикреплённых файлов');
      const buttons={continue:iconButton('continue','Продолжить выполнение'),pause:iconButton('pause','Пауза после ближайшего допустимого шага'),interrupt:iconButton('interrupt','Прервать выполнение сейчас')};
      controls.setAttribute('role','group');controls.setAttribute('aria-label','Общее управление выполнением инструмента');roles.setAttribute('role','group');roles.setAttribute('aria-label','Чаты участников');actions.setAttribute('role','group');actions.setAttribute('aria-label','Действия выбранного чата');
      for(const [action,button]of Object.entries(buttons)){button.dataset.sharedExecutionAction=action;button.disabled=true;controls.append(button);}
      const originalChildren=[...form.childNodes];
      const emptyMaterials=element('p','shared-chat-empty');emptyMaterials.textContent='В этом разговоре нет прикреплённых материалов.';
      const refreshMaterials=()=>{const hidden=[...library.children].some(node=>node!==emptyMaterials&&!node.hidden&&Boolean(node.textContent.trim()||node.querySelector('img,video,audio,canvas')));if(emptyMaterials.hidden!==hidden)emptyMaterials.hidden=hidden;if(!library.hidden)openOverlay(library,libraryBinding?.button||libraryButton);};
      const refreshVoiceExtras=()=>{const hidden=![...voiceExtras.children].some(node=>!node.hidden&&getComputedStyle(node).display!=='none'&&Boolean(node.textContent.trim()));if(voiceExtras.hidden!==hidden)voiceExtras.hidden=hidden;};
      const refreshContext=()=>{const hidden=![...context.children].some(node=>!node.hidden&&getComputedStyle(node).display!=='none'&&Boolean(node.textContent.trim()||node.querySelector('input,textarea,button,img')));if(context.hidden!==hidden)context.hidden=hidden;};
      const refreshActions=()=>{const hidden=![...actions.children].some(node=>!node.hidden&&(node.matches('button,input,select')||node.childElementCount||node.textContent.trim()));if(actions.hidden!==hidden)actions.hidden=hidden;};
      const actionsObserver=new MutationObserver(refreshActions);actionsObserver.observe(actions,{childList:true,subtree:true,attributes:true,attributeFilter:['hidden']});
      const contextObserver=new MutationObserver(refreshContext);contextObserver.observe(context,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['hidden','class']});
      const voiceExtrasObserver=new MutationObserver(refreshVoiceExtras);voiceExtrasObserver.observe(voiceExtras,{attributes:true,attributeFilter:['hidden'],subtree:true,childList:true,characterData:true});
      const libraryObserver=new MutationObserver(refreshMaterials);libraryObserver.observe(library,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['hidden']});
      top.append(controls,rolePicker,roles,actions);inputSlot.append(input);rail.append(tools,submit);body.append(inputSlot,rail);const footerRight=element('div','shared-chat-footer-right');footerRight.append(utilities,information);footer.append(footerLeft,footerRight);form.classList.add('shared-chat-composer');form.dataset.sharedChatKey=key;
      // Native children are deliberately retained until their owner supplies
      // their slots. Never clone a live textarea, listeners or attachment row.
      context.append(...originalChildren.filter(node=>node!==input));form.replaceChildren(resizeHandle,top,context,body,footer,library,limitsPopup);
      let destroyed=false,execution=null,executionBinding=null,optionsNow=options,voiceController=null,footerSerial=0,codeSerial=0,footerTimer=null,footerRevision=Symbol(),footerStarted=false,quickInline=false,limitsValue=null,limitsTimer=null,layoutFrame=null;
      let messageHistory=null,unsubscribeMessageSizing=null,singleRoleBinding=null;
      let libraryBinding=null,unsubscribeVoice=null,voiceState={canCancel:false},pending=false;
      const layoutMarks=[];
      const markLayout=(node,name)=>{if(node&&!node.classList.contains(name)){node.classList.add(name);layoutMarks.push([node,name]);}};
      const nativeVoice={button:iconButton('library','Записать голос'),cancelButton:element('button','shared-chat-voice-cancel'),retryButton:element('button','shared-chat-voice-retry'),status:element('span','shared-chat-voice-status')};
      nativeVoice.button.textContent='🎙';nativeVoice.cancelButton.type=nativeVoice.retryButton.type='button';nativeVoice.cancelButton.textContent='Отмена';nativeVoice.retryButton.textContent='Повторить';nativeVoice.cancelButton.hidden=nativeVoice.retryButton.hidden=nativeVoice.status.hidden=true;
      let observedAccountGeneration=global.desktopAPI?.workspace?.binding?.()?.accountGeneration??null;
      const footerCurrent=(serial,bound)=>{const current=global.desktopAPI?.workspace?.binding?.()||{},generation=current.accountGeneration??observedAccountGeneration;return !destroyed&&serial===footerSerial&&bound.projectId===current.projectId&&bound.contextEpoch===current.contextEpoch&&bound.accountGeneration===generation;};
      const renderLimits=value=>{
        limitsValue=value;const snapshot=value?.limits,access=value?.access,valid=snapshot?.coverage?.complete===true&&access?.confirmedReady===true;
        const presented=global.SharedChatPresentation.limits(snapshot||{},valid);
        limitSummary.textContent=presented.summary+' ▾';limitSummary.title=presented.title;
        limitsPopup.replaceChildren();
        const title=element('strong','');title.textContent=tr('limitsHelp','Лимиты текущего аккаунта');limitsPopup.append(title);
        const note=element('p','shared-chat-empty');note.textContent=!snapshot?tr('dataUnavailable','Данные пока недоступны.'):snapshot.stale?tr('dataStale','Сохранённые данные устарели.'):!snapshot.coverage?.complete||!access?.confirmedReady?tr('limitsUnconfirmed','Актуальность лимитов не подтверждена.'):tr('limitsConfirmed','Последние подтверждённые данные провайдера.');limitsPopup.append(note);
        for(const row of presented.windows){const line=element('div','shared-chat-limit-row'),label=element('span',''),amount=element('strong',''),reset=element('small','');label.textContent=row.label;amount.textContent=row.value||'—';reset.textContent=row.detail;line.append(label,amount,reset);limitsPopup.append(line);}
        if(snapshot?.updatedAt){const time=element('small','shared-chat-empty'),date=new Date(snapshot.updatedAt).toLocaleString(global.CanvasI18n?.getState().applied?.locale);time.textContent=tr('updated','Обновлено: '+date,{date});limitsPopup.append(time);}if(!limitsPopup.hidden)openOverlay(limitsPopup,limitSummary);
      };
      let codeValue=null;
      const paintCode=value=>{
        codeValue=value;const locale=global.CanvasI18n?.getState().applied?.locale,category=locale&&locale!=='ru'&&new Intl.PluralRules(locale).select(Number(value?.files))==='one'?'one':'other';
        codeSummary.textContent=value?.available?(value.files?tr('codeFiles.'+category,`Код проекта · ${value.files} файлов`,{count:value.files}):tr('codeUnchanged','Код · без изменений')):tr('codeUnavailable','Код · нет данных');
        codeSummary.title=value?.available?tr('codeChangesHelp','Изменения всего проекта относительно HEAD, включая пользовательские правки.')+'\n'+value.items.slice(0,20).map(item=>item.path).join('\n'):tr('codeUnconfirmed','Изменения кода не подтверждены источником. Нет данных не означает отсутствие изменений.');
      };
      const readFooter=async(includeCode=true)=>{
        const serial=++footerSerial,codeRequest=includeCode?++codeSerial:0,api=global.desktopAPI,bound={...(api?.workspace?.binding?.()||{})};bound.accountGeneration??=observedAccountGeneration;
        const [code,limits]=await Promise.allSettled([includeCode&&optionsNow.codeScopeAvailable!==false&&api?.git?.summaryReadonly?api.git.summaryReadonly():Promise.resolve(null),api?.codex?.accountLimitsReadonly?.()||Promise.resolve(null)]);
        if(destroyed||!footerCurrent(footerSerial,bound))return;
        if(includeCode&&codeRequest===codeSerial)paintCode(code.status==='fulfilled'?code.value:null);
        if(serial===footerSerial){const value=limits.status==='fulfilled'?limits.value:null,generation=value?.access?.accountGeneration;renderLimits(bound.accountGeneration===null||generation===bound.accountGeneration?value:null);if(observedAccountGeneration===null&&Number.isSafeInteger(generation)&&generation>=0)observedAccountGeneration=generation;}
      };
      const queueFooter=value=>{if(optionsNow.information)return;const generation=value?.accountGeneration;if(Number.isSafeInteger(generation)&&generation>=0){if(observedAccountGeneration!==null&&generation<observedAccountGeneration)return;const changed=generation!==observedAccountGeneration;observedAccountGeneration=generation;if(changed||value.invalidate){footerSerial++;renderLimits(null);}}if(footerTimer!==null)return;footerTimer=setTimeout(()=>{footerTimer=null;void readFooter(false);},120);};
      const unsubscribeLimits=global.desktopAPI?.codex?.subscribeAccountLimits?.(queueFooter);
      const closeLimits=()=>{closeOverlay(limitsPopup);limitsPopup.hidden=true;limitSummary.setAttribute('aria-expanded','false');clearInterval(limitsTimer);limitsTimer=null;};
      const toggleLimits=()=>{closeLibrary();if(!limitsPopup.hidden){closeLimits();return;}limitsPopup.hidden=false;limitSummary.setAttribute('aria-expanded','true');openOverlay(limitsPopup,limitSummary);void readFooter(true);limitsTimer=setInterval(()=>renderLimits(limitsValue),60000);};
      limitSummary.setAttribute('aria-expanded','false');limitSummary.addEventListener('click',toggleLimits);
      let preferredHeight=0;try{preferredHeight=Number(localStorage.getItem('vsc-shared-chat-input-height-v1'))||0;}catch{}
      const rememberHeight=()=>{preferredHeight=input.offsetHeight;try{localStorage.setItem('vsc-shared-chat-input-height-v1',String(preferredHeight));}catch{}};
      let resizing=null;
      const resizeInput=height=>{
        if(destroyed||!form.isConnected||form.clientWidth===0)return;
        const bounds=optionsNow.bounds||optionsNow.shell||optionsNow.root;
        if(!bounds||bounds===form) return;
        const minimum=Math.max(52,tools.offsetHeight+(submit.offsetHeight?submit.offsetHeight+5:0));
        const overhead=form.offsetHeight-body.offsetHeight;
        const history=optionsNow.history||bounds.querySelector('.shared-chat-history');
        // Count fixed layout neighbours, not currently unused flex space. A new
        // loading shell may not have stretched yet; treating that space as a
        // reservation would shrink the saved input height during the transition.
        let fixed=0,branch=form;
        for(let parent=form.parentElement;parent&&bounds.contains(parent);branch=parent,parent=parent.parentElement){
          const style=getComputedStyle(parent),flow=[...parent.children].filter(node=>{const s=getComputedStyle(node);return !node.hidden&&s.display!=='none'&&!['absolute','fixed'].includes(s.position);});
          fixed+=(parseFloat(style.paddingTop)||0)+(parseFloat(style.paddingBottom)||0);
          for(const node of flow)if(node!==branch&&node!==history&&!node.contains(history)){const s=getComputedStyle(node);fixed+=node.offsetHeight+(parseFloat(s.marginTop)||0)+(parseFloat(s.marginBottom)||0);}
          if(style.display.includes('flex')&&style.flexDirection==='column')fixed+=(parseFloat(style.rowGap)||0)*Math.max(0,flow.length-1);
          if(parent===bounds)break;
        }
        const limit=Math.max(minimum,Math.min(360,bounds.clientHeight-overhead-fixed-(history?48:0)));
        const wanted=Math.max(minimum,Math.min(limit,Number(height)||minimum));
        if(input.style.height!==wanted+'px')input.style.height=wanted+'px';
        input.style.maxHeight=limit+'px';resizeHandle.setAttribute('aria-valuenow',String(Math.round(wanted)));resizeHandle.setAttribute('aria-valuemin',String(minimum));resizeHandle.setAttribute('aria-valuemax',String(limit));
      };
      const resizeStart=event=>{if(event.button!==0)return;resizing={y:event.clientY,height:input.offsetHeight};resizeHandle.setPointerCapture(event.pointerId);event.preventDefault();};
      const resizeMove=event=>{if(resizing){resizeInput(resizing.height+resizing.y-event.clientY);preferredHeight=input.offsetHeight;}};
      const resizeEnd=()=>{if(resizing)rememberHeight();resizing=null;};
      const resizeKey=event=>{if(['ArrowUp','ArrowDown','Home'].includes(event.key)){event.preventDefault();resizeInput(event.key==='Home'?52:input.offsetHeight+(event.key==='ArrowUp'?16:-16));rememberHeight();}};
      resizeHandle.addEventListener('pointerdown',resizeStart);resizeHandle.addEventListener('pointermove',resizeMove);resizeHandle.addEventListener('pointerup',resizeEnd);resizeHandle.addEventListener('pointercancel',resizeEnd);resizeHandle.addEventListener('lostpointercapture',resizeEnd);resizeHandle.addEventListener('keydown',resizeKey);
      const closeRoles=()=>{closeOverlay(roles);form.dataset.sharedRoleMenuOpen='false';rolePicker.setAttribute('aria-expanded','false');};
      const fitRoles=()=>{
        if(destroyed||!form.isConnected)return;
        const wasOpen=quickSettings.open,wasInline=quickInline;
        let inline=form.clientWidth>=900;
        form.dataset.sharedSettingsInline=String(inline);
        if(inline){
          // Measure the complete, unwrapped native settings row. A wrapped
          // descendant's scrollWidth cannot prove that the controls fit.
          closeOverlay(quickSettingsBody);quickSettings.open=true;
          const gap=parseFloat(getComputedStyle(footer).columnGap)||0;
          const neededLeft=Math.max(footerLeft.scrollWidth,footerLeft.getBoundingClientRect().width);
          inline=neededLeft+footerRight.getBoundingClientRect().width+gap<=footer.clientWidth+1;
          form.dataset.sharedSettingsInline=String(inline);
        }
        quickSettings.open=inline||(!wasInline&&wasOpen);quickInline=inline;
        if(inline)closeOverlay(quickSettingsBody);else if(quickSettings.open)openOverlay(quickSettingsBody,quickSettingsTitle);
        form.dataset.sharedRoleOverflow='false';const haveRoles=Boolean(roles.childElementCount),wanted=controls.offsetWidth+roles.scrollWidth+(roles.offsetWidth?2:0)+(actions.hidden?0:actions.scrollWidth)+18,overflow=haveRoles&&wanted>top.clientWidth;form.dataset.sharedRoleOverflow=String(overflow);rolePicker.hidden=!overflow;const selected=roles.querySelector('[aria-selected="true"],.active,[aria-pressed="true"]');rolePicker.textContent=(selected?.textContent.trim()||'Чаты')+' ▾';if(!overflow)closeRoles();
      };
      const queueLayout=()=>{if(layoutFrame!==null||destroyed)return;layoutFrame=requestAnimationFrame(()=>{layoutFrame=null;fitRoles();if(!resizing)resizeInput(preferredHeight);});};
      const footerContentObserver=new MutationObserver(queueLayout);footerContentObserver.observe(footer,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['hidden','class']});
      const roleResize=new ResizeObserver(queueLayout);roleResize.observe(form);roleResize.observe(top);roleResize.observe(roles);roleResize.observe(actions);roleResize.observe(context);roleResize.observe(footer);let observedBounds=null;
      const toggleRoles=()=>{const open=form.dataset.sharedRoleMenuOpen!=='true';form.dataset.sharedRoleMenuOpen=String(open);rolePicker.setAttribute('aria-expanded',String(open));if(open){openOverlay(roles,rolePicker);roles.querySelector('button:not(:disabled)')?.focus({preventScroll:true});}else closeOverlay(roles);};
      const selectRole=event=>{if(event.target.closest('button'))closeRoles();};rolePicker.addEventListener('click',toggleRoles);roles.addEventListener('click',selectRole);
      const closeLibrary=()=>{closeOverlay(library);library.hidden=true;libraryButton.setAttribute('aria-expanded','false');};
      const toggleLibrary=()=>{closeLimits();library.hidden=!library.hidden;libraryButton.setAttribute('aria-expanded',String(!library.hidden));if(!library.hidden){openOverlay(library,libraryBinding?.button||libraryButton);library.focus({preventScroll:true});}else closeOverlay(library);};
      library.tabIndex=-1;
      const renderLibrary=()=>{
        if(!libraryBinding)return;
        const button=libraryBinding.button,cancel=voiceState.canCancel;
        button.dataset.sharedLibraryMode=cancel?'cancel':'library';
        const title=cancel?tr('cancelRecording','Отменить запись'):tr('library','Библиотека прикреплённых файлов');
        button.title=title;button.setAttribute('aria-label',title);button.inert=Boolean(pending&&!cancel);for(const mic of nodes(optionsNow.voice))mic.inert=Boolean(pending&&!voiceState.canCancel);
        if(cancel){closeLibrary();optionsNow.closeLibrary?.();button.disabled=false;button.removeAttribute('aria-expanded');button.removeAttribute('aria-haspopup');}
        else {button.disabled=libraryBinding.disabled;button.setAttribute('aria-haspopup','dialog');button.setAttribute('aria-expanded',String(!library.hidden));}
        const icon=cancel?'<path d="m6 6 12 12M18 6 6 18"/>':symbols.library;
        if(button.dataset.sharedLibraryIcon!==(cancel?'cancel':'library')){button.innerHTML=`<svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg>`;button.dataset.sharedLibraryIcon=cancel?'cancel':'library';}
      };
      const bindLibrary=button=>{
        if(libraryBinding?.button!==button){
          if(libraryBinding)libraryBinding.button.onclick=libraryBinding.original;
          libraryBinding={button,original:button===libraryButton?null:button.onclick,disabled:button.disabled};
          button.onclick=event=>{event.preventDefault();if(voiceState.canCancel){void global.VoiceRecorder?.cancelForInput(input);return;}if(button.disabled)return;if(libraryBinding.original)libraryBinding.original.call(button,event);else toggleLibrary();};
        }else if(!voiceState.canCancel)libraryBinding.disabled=button.disabled;
        renderLibrary();
      };
      const connectVoice=()=>{if(unsubscribeVoice||!global.VoiceRecorder?.subscribeForInput)return;unsubscribeVoice=global.VoiceRecorder.subscribeForInput(input,value=>{voiceState=value;renderLibrary();refreshVoiceExtras();});};
      global.addEventListener('voice:ready',connectVoice);
      const settingsToggle=()=>{if(quickSettings.open&&!quickInline)openOverlay(quickSettingsBody,quickSettingsTitle);else closeOverlay(quickSettingsBody);};quickSettings.addEventListener('toggle',settingsToggle);
      const sendObserver=new MutationObserver(()=>{for(const button of nodes(optionsNow.send))global.SharedChatPresentation.decorateSend(button);});sendObserver.observe(submit,{childList:true,subtree:true,characterData:true});

      const paintExecutionTitles=()=>{
        const i18n=global.CanvasI18n;
        const title=execution?.titleKey&&i18n?.getState().applied?i18n.t(execution.titleKey,execution.titleArgs):execution?.title;
        controls.title=title||tr('executionUnavailable','Состояние выполнения инструмента недоступно');
        for(const [action,button]of Object.entries(buttons)){
          button.title=[tr(action,{continue:'Продолжить выполнение',pause:'Пауза после ближайшего допустимого шага',interrupt:'Прервать выполнение сейчас'}[action]),title,execution?.reason].filter(Boolean).join(' · ');
          button.setAttribute('aria-label',button.title);
        }
      };
      const paintEmptyMaterials=()=>{const key=optionsNow.materialsUnavailable?'materialsUnavailable':'emptyMaterials';if(global.CanvasI18n?.getState().applied)global.CanvasI18n.bind(emptyMaterials,'chat.'+key);};
      const localizeChrome=()=>{
        const i18n=global.CanvasI18n;if(destroyed||!i18n?.getState().applied)return;
        for(const [node,key,attribute]of [[unavailableAttach,'attachUnavailable','title'],[unavailableAttach,'attachUnavailable','aria-label'],[quickSettingsTitle,'settings'],[quickSettingsTitle,'settingsHelp','title'],[quickSettingsTitle,'settingsHelp','aria-label'],[rolePicker,'chooseRole','aria-label'],[limitsPopup,'limits','aria-label'],[resizeHandle,'resize','aria-label'],[resizeHandle,'resizeHelp','title'],[libraryButton,'library','title'],[libraryButton,'library','aria-label'],[library,'library','aria-label'],[controls,'execution','aria-label'],[roles,'roles','aria-label'],[actions,'actions','aria-label'],[emptyMaterials,'emptyMaterials'],[nativeVoice.cancelButton,'cancel'],[nativeVoice.retryButton,'retry']])i18n.bind(node,key==='cancel'?'action.cancel':'chat.'+key,{attribute});
        paintEmptyMaterials();paintCode(codeValue);renderLimits(limitsValue);renderLibrary();paintExecutionTitles();queueLayout();
      };
      let loadingTextBindings=[];
      const unsubscribeLocale=global.CanvasI18n?.subscribe(localizeChrome);localizeChrome();

      const outside=event=>{if(!quickInline&&!quickSettings.contains(event.target))quickSettings.open=false;if(!roles.contains(event.target)&&!rolePicker.contains(event.target))closeRoles();if(!limitsPopup.hidden&&!limitsPopup.contains(event.target)&&!limitSummary.contains(event.target)){closeLimits();}if(!library.hidden&&!library.contains(event.target)&&!libraryButton.contains(event.target))closeLibrary();};
      const escape=event=>{if(event.key==='Escape'&&!quickInline&&quickSettings.open){event.preventDefault();event.stopPropagation();quickSettings.open=false;quickSettingsTitle.focus({preventScroll:true});}if(event.key==='Escape'&&form.dataset.sharedRoleMenuOpen==='true'){event.preventDefault();event.stopPropagation();closeRoles();rolePicker.focus({preventScroll:true});}if(event.key==='Escape'&&!limitsPopup.hidden){event.preventDefault();event.stopPropagation();closeLimits();limitSummary.focus({preventScroll:true});}if(event.key==='Escape'&&!library.hidden){event.preventDefault();event.stopPropagation();closeLibrary();libraryButton.focus({preventScroll:true});}};
      const onKey=event=>{if(event.isComposing||event.keyCode===229||event.repeat)return;if(event.key==='Enter'&&!event.shiftKey&&optionsNow.onEnter){event.preventDefault();optionsNow.onEnter();}};
      const execute=event=>{const action=event.target.closest?.('[data-shared-execution-action]')?.dataset.sharedExecutionAction;if(!action||destroyed||optionsNow.executionButtons?.[action]||buttons[action].disabled||!execution)return;const captured=execution;void Promise.resolve(optionsNow.onExecution?.(action,captured)).catch(error=>optionsNow.onError?.(error));};
      document.addEventListener('pointerdown',outside,true);form.addEventListener('keydown',escape);input.addEventListener('keydown',onKey);controls.addEventListener('click',execute);
      view={resize:()=>{if(!resizing)resizeInput(preferredHeight);},key,form,input,top,controls,roles,actions,context,body,tools,submit,voiceExtras,footer,footerLeft,information,library,libraryButton,buttons,
        update(next){if(destroyed)return;this.setLoading(false);if(!next.information&&(!footerStarted||next.footerRevision!==footerRevision)){footerStarted=true;footerRevision=next.footerRevision;void readFooter(true);}markLayout(next.shell,'shared-chat-shell');markLayout(next.history,'shared-chat-history');if(next.enableVoice&&!next.voice){next={...next,voice:nativeVoice.button,cancel:nativeVoice.cancelButton,retry:nativeVoice.retryButton,voiceStatus:nativeVoice.status};if(!voiceController)voiceController=global.VoiceRecorder?.attach({...nativeVoice,input});nativeVoice.button.disabled=Boolean(input.disabled||input.readOnly);}optionsNow=next;if(next.history&&messageHistory!==next.history&&global.CodexMessageSizing){unsubscribeMessageSizing?.();messageHistory=next.history;unsubscribeMessageSizing=global.CodexMessageSizing.register(next.history);}const bounds=next.bounds||next.shell||next.root;if(bounds&&bounds!==form&&bounds!==observedBounds){if(observedBounds)roleResize.unobserve(observedBounds);observedBounds=bounds;roleResize.observe(bounds);}for(const [action,button]of Object.entries(next.executionButtons||{})){button.type='button';button.hidden=false;button.classList.add('shared-chat-icon');button.dataset.sharedExecutionAction=action;button.innerHTML=`<svg viewBox="0 0 24 24" aria-hidden="true">${symbols[action]}</svg>`;}place(controls,Object.entries(buttons).map(([action,button])=>next.executionButtons?.[action]||button));for(const node of nodes(next.actions)){node.classList.add('shared-chat-native-actions');for(const button of [node,...node.querySelectorAll('button')])if(button.tagName==='BUTTON')button.classList.remove('primary');}form.dataset.sharedChatKind=next.kind||'';if(next.roleClass)roles.className=`shared-chat-group shared-chat-roles ${next.roleClass}`;if(roles.parentElement!==top||actions.parentElement!==top)top.replaceChildren(controls,rolePicker,roles,actions);for(const node of nodes(next.roles))if(node.tagName!=='BUTTON'&&node.childElementCount)node.classList.add('shared-chat-native-roles');singleRoleBinding?.();singleRoleBinding=null;singleRole.textContent=next.roleLabel||'';if(next.roleLabelKey&&global.CanvasI18n?.getState().applied)singleRoleBinding=global.CanvasI18n.bind(singleRole,next.roleLabelKey);place(roles,next.roles||(next.roleLabel?singleRole:null));place(actions,[...nodes(next.actions),...nodes(next.localStop)]);roles.hidden=!roles.childElementCount;refreshActions();place(tools,[...nodes(next.attach||unavailableAttach),next.libraryControl||libraryButton,...nodes(next.voice)]);libraryButton.disabled=Boolean(next.materialsUnavailable);bindLibrary(next.libraryControl||libraryButton);connectVoice();for(const cancel of nodes(next.cancel))cancel.dataset.sharedVoiceCancel='true';for(const button of nodes(next.voice))button.dataset.sharedChatVoice="";for(const button of nodes(next.localStop)){button.type='button';button.classList.add('shared-chat-local-stop');button.textContent='×';button.setAttribute('aria-label',button.title||'Остановить ответ этого чата');}place(submit,nodes(next.send));const sendButton=nodes(next.send)[0];if(sendButton?.tagName==='BUTTON'){sendButton.classList.add('primary');if(sendButton.textContent.trim()==='↑')sendButton.textContent='Отправить ↑';}place(voiceExtras,[...nodes(next.cancel),...nodes(next.retry),...nodes(next.voiceStatus)]);refreshVoiceExtras();if(next.navigation){const navigation=next.navigation;nativeNavigation.setAttribute('aria-label',navigation.label);nativeNavigation.title=navigation.label;nativeNavigation.replaceChildren();if(!navigation.selectedId)nativeNavigation.add(new Option(navigation.placeholder||'Нет выбранной задачи',''));for(const item of navigation.items||[])nativeNavigation.add(new Option(item.title,item.id,false,item.id===navigation.selectedId));nativeNavigation.disabled=!(navigation.items||[]).length;}place(quickSettingsBody,next.footerSettings);quickSettings.hidden=!nodes(next.footerSettings).length;place(footerLeft,[...(next.navigation?[nativeNavigation,...nodes(next.footerLeft)]:nodes(next.footerLeft)),...(quickSettings.hidden?[]:[quickSettings])]);place(information,next.information||[codeSummary,limitSummary]);information.hidden=false;footer.hidden=false;place(utilities,next.utilities);utilities.hidden=!utilities.childElementCount;place(context,[...nodes(next.context),voiceExtras]);refreshContext();place(library,[...nodes(next.materials),emptyMaterials]);emptyMaterials.textContent=next.materialsUnavailable?'Материалы этого разговора недоступны.':'В этом разговоре нет прикреплённых материалов.';paintEmptyMaterials();refreshMaterials();libraryButton.disabled=Boolean(next.materialsUnavailable);for(const button of nodes(next.attach||unavailableAttach))if(button.tagName==='BUTTON'){button.type='button';button.classList.add('shared-chat-attach');button.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m8 13 6-6a3 3 0 0 1 4 4l-8 8a5 5 0 0 1-7-7l8-8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';}for(const button of [...nodes(next.actions),...nodes(next.roles)])if(button.tagName==='BUTTON')button.type='button';if(next.execution!==undefined)this.setExecution(next.execution);for(const button of nodes(next.send))global.SharedChatPresentation.decorateSend(button);renderLibrary();fitRoles();if(!resizing)resizeInput(preferredHeight);queueLayout();},
        setLoading(value,message='Загрузка чата…',messageKey=message==='Загрузка чата…'?'chat.loading':null){pending=Boolean(value);form.dataset.sharedChatLoading=String(pending);const bound=global.desktopAPI?.workspace?.binding?.()||{},same=executionBinding&&bound.projectId===executionBinding.projectId&&bound.contextEpoch===executionBinding.contextEpoch&&bound.accountGeneration===executionBinding.accountGeneration;for(const node of [roles,actions,footerLeft,utilities]){node.inert=pending;node.setAttribute('aria-disabled',String(pending));}input.inert=pending;for(const button of nodes(optionsNow.attach))button.inert=pending;submit.inert=pending;controls.inert=Boolean(pending&&(!execution||!same));renderLibrary();if(pending)form.setAttribute('aria-busy','true');else if(form.dataset.sharedChatSkeleton==='true')form.setAttribute('aria-busy','false');if(form.dataset.sharedChatSkeleton==='true'){const note=optionsNow.history?.querySelector('.shared-chat-loading-note');if(note)note.textContent=message;input.placeholder=message;loadingTextBindings.forEach(dispose=>dispose());loadingTextBindings=[];if(messageKey&&global.CanvasI18n){if(note)loadingTextBindings.push(global.CanvasI18n.bind(note,messageKey));loadingTextBindings.push(global.CanvasI18n.bind(input,messageKey,{attribute:'placeholder'}));}}},
        setExecution(value){execution=value?Object.freeze({...value}):null;executionBinding=value?{...(global.desktopAPI?.workspace?.binding?.()||{})}:null;const allowed=new Set(value?.allowedActions||[]);controls.inert=Boolean(pending&&!execution);controls.dataset.state=value?.state||'unavailable';controls.title=value?.title||'Состояние выполнения инструмента недоступно';controls.dataset.executionOwner=value?.ownerId||'';controls.dataset.executionRevision=String(value?.revision||'');for(const [action,button]of Object.entries(buttons)){button.disabled=!allowed.has(action);button.dataset.state=value?.pendingAction===action?'pending':value?.activeAction===action?'active':'idle';button.setAttribute('aria-pressed',String(value?.activeAction===action));button.setAttribute('aria-busy',String(value?.pendingAction===action));button.title=[{continue:'Продолжить выполнение',pause:'Пауза после ближайшего допустимого шага',interrupt:'Прервать выполнение сейчас'}[action],value?.title,value?.reason].filter(Boolean).join(' · ');button.setAttribute('aria-label',button.title);}paintExecutionTitles();},
        destroy(){if(destroyed)return;destroyed=true;loadingTextBindings.forEach(dispose=>dispose());singleRoleBinding?.();unsubscribeLocale?.();resizing=null;execution=null;footerSerial++;closeLimits();unsubscribeVoice?.();unsubscribeMessageSizing?.();global.removeEventListener('voice:ready',connectVoice);sendObserver.disconnect();footerContentObserver.disconnect();closeRoles();closeOverlay(quickSettingsBody);quickSettings.removeEventListener('toggle',settingsToggle);if(layoutFrame!==null)cancelAnimationFrame(layoutFrame);if(libraryBinding)libraryBinding.button.onclick=libraryBinding.original;for(const cancel of nodes(optionsNow.cancel))delete cancel.dataset.sharedVoiceCancel;codeSerial++;clearTimeout(footerTimer);unsubscribeLimits?.();limitSummary.removeEventListener('click',toggleLimits);for(const [node,name]of layoutMarks)node.classList.remove(name);libraryObserver.disconnect();voiceExtrasObserver.disconnect();contextObserver.disconnect();actionsObserver.disconnect();roleResize.disconnect();rolePicker.removeEventListener('click',toggleRoles);roles.removeEventListener('click',selectRole);resizeHandle.removeEventListener('pointerdown',resizeStart);resizeHandle.removeEventListener('pointermove',resizeMove);resizeHandle.removeEventListener('pointerup',resizeEnd);resizeHandle.removeEventListener('pointercancel',resizeEnd);resizeHandle.removeEventListener('lostpointercapture',resizeEnd);resizeHandle.removeEventListener('keydown',resizeKey);void voiceController?.destroy();document.removeEventListener('pointerdown',outside,true);form.removeEventListener('keydown',escape);input.removeEventListener('keydown',onKey);controls.removeEventListener('click',execute);libraryButton.removeEventListener('click',toggleLibrary);closeLibrary();views.delete(form);}
      };views.set(form,view);
    }
    if(options.root)roots.set(options.root,view);
    view.update(options);return view;
  }
  function loading(root,{kind='loading',message='Загрузка чата…',messageKey=message==='Загрузка чата…'?'chat.loading':null,pending=true}={}){
    const current=roots.get(root);
    if(current&&root.contains(current.form)){if(current.form.dataset.sharedChatKind!==kind)current.setExecution(null);current.setLoading(pending,message,messageKey);return current;}
    const shell=element('div','shared-chat-shell'),history=element('div','shared-chat-history'),form=element('form',''),input=element('textarea',''),send=element('button',''),attach=iconButton('library','Прикрепить файл'),voice=iconButton('library','Записать голос');
    history.setAttribute('aria-live','polite');const note=element('p','shared-chat-loading-note');note.textContent=message;history.append(note);
    input.name='message';input.disabled=true;input.setAttribute('aria-label','Сообщение');input.placeholder=pending?'Загрузка чата…':message;send.type='submit';send.disabled=true;send.textContent='Отправить ↑';attach.disabled=voice.disabled=true;voice.dataset.sharedChatVoice='';
    const i18n=global.CanvasI18n;
    i18n?.bind(input,'chat.composeMessage',{attribute:'aria-label'});
    for(const attribute of ['title','aria-label']){
      i18n?.bind(attach,'chat.attachFile',{attribute});
      i18n?.bind(voice,'chat.record',{attribute});
    }
    send.dataset.i18nSendKey='action.send';
    form.append(input,send);form.addEventListener('submit',event=>event.preventDefault());shell.append(history,form);root.replaceChildren(shell);form.setAttribute('aria-busy',String(pending));
    form.dataset.sharedChatSkeleton='true';const view=mount({root,bounds:root,shell,history,form,input,key:'loading:'+kind,kind,attach,voice,send,materialsUnavailable:true});view.setLoading(pending,message,messageKey);return view;
  }
  global.SharedChatView={mount,loading,renderHistory,get:form=>views.get(form)||roots.get(form)||null,dispose:root=>{roots.get(root)?.destroy();roots.delete(root);}};
})(typeof window==='undefined'?globalThis:window);
