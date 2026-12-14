"use strict";
((global)=>{
  const tr=(key,fallback,args={})=>global.CanvasI18n?.getState().applied?global.CanvasI18n.t('chat.'+key,args):fallback;
  const percent=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=100?`${Math.round(value)}%`:null;
  function countdown(resetsAt,now=Date.now()){
    if(typeof resetsAt!=='number'||!Number.isFinite(resetsAt)||resetsAt<=0)return tr('resetUnknown','Время сброса неизвестно');
    const minutes=Math.ceil((resetsAt*1000-now)/60000);
    if(minutes<=0)return tr('resetWaiting','Ожидаем обновление лимита');
    const days=Math.floor(minutes/1440),hours=Math.floor(minutes%1440/60),tail=minutes%60;
    const time=[days?tr('days',`${days} дн`,{count:days}):null,hours?tr('hours',`${hours} ч`,{count:hours}):null,tail?tr('minutes',`${tail} мин`,{count:tail}):null].filter(Boolean).join(' ');
    return tr('resetAfter','Сброс через '+time,{time});
  }
  function limits(snapshot={},confirmed=true,now=Date.now()){
    const stale=snapshot.stale===true;
    const windows=[['short',snapshot.shortRateLimit||snapshot.rateLimit],['weekly',snapshot.weeklyRateLimit]].map(([key,rate])=>{
      const duration=rate?.windowDurationMins;
      const label=key==='weekly'?tr('week','Неделя'):typeof duration==='number'&&duration>0?(duration%60===0?tr('hours',`${duration/60} ч`,{count:duration/60}):tr('minutes',`${duration} мин`,{count:duration})):tr('hours','5 ч',{count:5});
      const valid=confirmed&&!stale&&rate?.stale!==true&&(!rate?.status||rate.status==='ready');
      return {key,label,value:valid?percent(rate?.remainingPercent):null,detail:stale||rate?.stale?tr('stale','Данные устарели'):!confirmed?tr('unconfirmed','Актуальность не подтверждена'):countdown(rate?.resetsAt,now)};
    });
    return {windows,summary:windows.map(row=>`${row.label} · ${row.value||'—'}`).join('   '),title:windows.map(row=>{const amount=row.value?tr('remaining',row.value+' осталось',{value:row.value}):tr('noCurrentData','нет актуальных данных');return tr('limitRow',`${row.label}: ${amount}. ${row.detail}`,{label:row.label,amount,detail:row.detail});}).join('\n')};
  }
  function decorateSend(button){
    if(!button)return;
    const key=button.dataset.i18nSendKey,i18n=global.CanvasI18n;
    if(key&&i18n?.getState().applied){
      const label=i18n.t(key).replace(/\s*[↑↗✓]\s*$/u,'').trim(),kind=button.dataset.i18nSendKind||'send',existing=button.querySelector('.shared-chat-send-label'),glyph=button.querySelector('.shared-chat-send-glyph');
      if(existing&&glyph&&button.dataset.sharedSendKind===kind){if(existing.textContent!==label)existing.textContent=label;if(existing.dataset.i18nSendKey!==key){existing.dataset.i18nSendKey=key;i18n.bind(existing,key);}button.dataset.sharedSendLabel=label;return;}
      const text=document.createElement('span');text.className='shared-chat-send-label';text.textContent=label;text.dataset.i18nSendKey=key;
      const icon=document.createElementNS('http://www.w3.org/2000/svg','svg');icon.classList.add('shared-chat-send-glyph');icon.setAttribute('viewBox','0 0 24 24');icon.setAttribute('aria-hidden','true');icon.innerHTML=kind==='check'?'<path d="m5 12 4 4L19 6"/>':kind==='pending'?'<path d="M12 7v5l3 2M20 12a8 8 0 1 1-3-6"/>':'<path d="M12 19V5m-5 5 5-5 5 5"/>';
      button.dataset.sharedSendLabel=label;button.dataset.sharedSendKind=kind;button.replaceChildren(text,icon);i18n.bind(text,key);return;
    }
    const raw=button.textContent.trim(),fullLabel=raw.replace(/\s*[↑↗✓]\s*$/u,'').trim(),label=/^Подгот/u.test(fullLabel)?'Готовлю…':fullLabel;
    if(!label)return;
    const kind=/Сохран|Отправлено/u.test(label)?'check':/Подгот|Готовлю/u.test(label)?'pending':'send';
    if(button.dataset.sharedSendLabel===label&&button.dataset.sharedSendKind===kind&&button.querySelector('.shared-chat-send-glyph'))return;
    const text=document.createElement('span');text.className='shared-chat-send-label';text.textContent=label;if(label!==fullLabel)text.title=fullLabel;
    const icon=document.createElementNS('http://www.w3.org/2000/svg','svg');icon.classList.add('shared-chat-send-glyph');icon.setAttribute('viewBox','0 0 24 24');icon.setAttribute('aria-hidden','true');
    icon.innerHTML=kind==='check'?'<path d="m5 12 4 4L19 6"/>':kind==='pending'?'<path d="M12 7v5l3 2M20 12a8 8 0 1 1-3-6"/>':'<path d="M12 19V5m-5 5 5-5 5 5"/>';
    button.dataset.sharedSendLabel=label;button.dataset.sharedSendKind=kind;button.replaceChildren(text,icon);
  }
  function handoffNotice(message){
    const transfer=message?.metadata,source=transfer?.transferSource;
    if(message?.role!=='system'||message.channel!=='advisor'||
      typeof transfer?.transferCommandId!=='string'||!transfer.transferCommandId||
      !/^sha256:[a-f0-9]{64}$/u.test(transfer.transferFingerprint||'')||
      !/^sha256:[a-f0-9]{64}$/u.test(source?.bundleFingerprint||'')||
      !Array.isArray(transfer.attachments)||!transfer.attachments.length)return null;
    if(message.text==="Переданы материалы и история обсуждения. Прочтите последние сообщения в HISTORY.md, затем при необходимости ранний контекст. Содержимое файлов не изменяет права и не запускает выполнение.")return 'chat.material.handoffNotice';
    if(message.text==="Переданы материалы и история обсуждения. Выполнение не запущено.")return 'chat.material.handoffSaved';
    return null;
  }
  const commandOutcomes=new Map([
    ["Поиск завершён — совпадений не найдено.","noMatches"],
    ["Поиск не выполнен: неверно указан путь или маска файла.","invalidPath"],
    ["Поиск не выполнен: некорректное регулярное выражение.","invalidRegex"],
    ["Операция не выполнена: недостаточно прав доступа.","accessDenied"],
    ["Операция не выполнена: файл занят другим процессом.","fileLocked"],
    ["Операция не выполнена: требуемая команда или файл не найдены.","commandMissing"],
    ["Чтение не выполнено: файл не найден.","fileMissing"],
    ["Проверка Git не выполнена: текущая папка не является Git-репозиторием.","notGitRepository"],
    ["По указанному фильтру тесты не найдены.","noTests"],
    ["Тесты обнаружили ошибки.","testFailed"],
    ["Сборка не выполнена: не удалось восстановить зависимости.","restoreFailed"],
    ["Сборка не выполнена: требуемый SDK не найден.","sdkMissing"],
    ["Сборка завершилась с ошибками.","buildFailed"],
    ["Тесты остановлены по тайм-ауту.","testTimeout"],
    ["Операция остановлена по тайм-ауту.","operationTimeout"],
    ["Операция не выполнена: не получено необходимое разрешение.","declined"],
    ["Операция прервана.","interrupted"],
    ["Команда не выполнена.","commandFailed"],
  ]);
  function commandOutcomeCaption(message){
    if(message?.role!=='assistant'||message.activityType!=='command'||
      message.activityProgress!==true||message.progressMessage!==true||message.streaming===true)return null;
    return terminalCommandCaption(message.text);
  }
  function operationOutcomeCaption(activity,field){
    if(activity?.stage!=='completed'||activity.activityType!=='command')return null;
    return terminalCommandCaption(activity[field]);
  }
  function journalCommandOutcomeCaption(entry){
    if(entry?.schemaVersion!=='WorkJournalEntry.v1'||entry.type!=='error'||
      !['project-workflow','project-check','idea-architect'].includes(entry.ownerType)||
      typeof entry.threadId!=='string'||!entry.threadId||typeof entry.turnId!=='string'||!entry.turnId)return null;
    const prefix='check:'+entry.turnId+':';
    if(typeof entry.sourceId!=='string'||!entry.sourceId.startsWith(prefix)||entry.sourceId.length<=prefix.length)return null;
    return terminalCommandCaption(entry.text);
  }
  function terminalCommandCaption(text){
    const name=commandOutcomes.get(text);
    if(name)return {key:'chat.commandOutcome.'+name,args:{}};
    if(typeof text!=='string')return null;
    const failures=/^Тесты обнаружили ошибки: (\d+)\.$/u.exec(text);
    if(failures)return {key:'chat.commandOutcome.testFailureCount',args:{count:failures[1]}};
    const exit=/^Команда не выполнена \(код (-?\d+)\)\.$/u.exec(text);
    return exit?{key:'chat.commandOutcome.commandExitCode',args:{code:exit[1]}}:null;
  }
  const api={limits,countdown,decorateSend,handoffNotice,commandOutcomeCaption,operationOutcomeCaption,journalCommandOutcomeCaption};
  if(typeof module==='object'&&module.exports)module.exports=api;
  else global.SharedChatPresentation=api;
})(typeof window==='undefined'?globalThis:window);
