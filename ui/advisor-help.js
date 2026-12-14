"use strict";
const ADVISOR_HELP=Object.freeze({
 advisorModes:"Codex — текстовый разговор через аккаунт. Live — голосовой разговор через OpenAI API. Выбор не включает ассистента; работающие поручения сохраняются.",
 advisorLiveVoice:"Голос ответа Live. У Codex сейчас нет озвучивания.",
 advisorLiveFileScope:"Откуда инструменты Canvas могут читать файлы. Это не разрешение записи и не профиль прямых действий Codex.",
 advisorProfile:"Права прямых действий разговорного Codex: только чтение, запись в явно разрешённых папках или работа на компьютере по поручению. Штатное внедрение использует собственные настройки.",
 advisorAttachFolder:"Явно разрешённая папка для прямой работы Codex. Открытие проекта в Canvas само по себе не разрешает запись. Список изменяется сразу.",
 advisorMemoryEnabled:"Учитывать сохранённые предпочтения и сведения, включая их чтение инструментами. Выключение не удаляет записи и уже увиденный контекст; для чистого контекста начните новый разговор. Запреты остаются действующими.",
 advisorProactivity:"Разрешает автоматические сообщения о выбранных событиях. Модель не работает непрерывно и не делает периодические обходы.",
 advisorDnd:"Не начинать новые автоматические сообщения и пробуждения. Работающие задачи и сохранение вопросов продолжаются. Вы можете обратиться сами.",
 advisorNotifyDetail:"Только итог, важные события или подробный ход. Флажки отдельных видов событий всё равно учитываются. В Codex сообщения текстовые.",
 advisorWakePriority:"Важность события для пробуждения после автоматического сна. Ручную паузу событие не отменяет.",
 advisorErrorAnalysis:"Не исследовать ошибку, спросить или автоматически передать Аналитику. Исследование не является исправлением. «Не беспокоить» приглушает уведомления, но не отменяет разрешённое исследование.",
 advisorRetention:"Срок хранения личной истории. Смена политики применяется после сохранения; проектные задачи и их вопросы имеют собственный жизненный цикл.",
 advisorFullReset:"Новый личный контекст с архивированием заметок и памяти. Проектные дела, вопросы, материалы, настройки и разрешения сохраняются.",
 advisorNewConversation:"Начать чистый личный разговор. Сохранённые договорённости и проектные задачи остаются.",
 advisorPausePhrase:"Команда в начале отдельной реплики сразу приглушает разговор и блокирует обычный вход. Поручения продолжаются, локальный слушатель остаётся включённым.",
 advisorWakePhrase:"Ваша команда пробуждения в начале отдельной реплики. Проверка помогает убедиться, что локальный распознаватель её слышит.",
 advisorNotifyQuestion:"Сообщать об ожидающих вопросах. Само сообщение не отвечает на вопрос и не закрывает его.",
 advisorNotifyError:"Сообщать об ошибках. Это независимо от настройки исследования ошибки.",
 advisorNotifyCompleted:"Сообщать о завершении задачи.",advisorNotifyStarted:"Сообщать о начале задачи.",advisorNotifyStage:"Сообщать о переходах между этапами.",advisorNotifyProgress:"Сообщать о ходе отдельных шагов.",advisorNotifyAnalysis:"Сообщать, когда Аналитик закончил ответ. Сам ответ и его статус сохраняются независимо от этого флажка."
});
function attachAdvisorHelp(root=document){
 if(window.CanvasDetailedHelp)return {hide:window.CanvasDetailedHelp.hide};
 const popup=document.createElement("div");popup.className="advisor-help-popover";popup.id="advisorHelpPopup";popup.setAttribute("role","tooltip");popup.hidden=true;document.body.append(popup);let current=null;
 const hide=()=>{current?.setAttribute("aria-expanded","false");current=null;popup.hidden=true;};
 const show=(button,text)=>{current?.setAttribute("aria-expanded","false");current=button;button.setAttribute("aria-expanded","true");popup.textContent=text;popup.hidden=false;const r=button.getBoundingClientRect();popup.style.left=`${Math.max(12,Math.min(r.left,innerWidth-popup.offsetWidth-12))}px`;popup.style.top=`${Math.max(12,Math.min(r.bottom+6,innerHeight-popup.offsetHeight-12))}px`;};
 for(const [id,text]of Object.entries(ADVISOR_HELP)){const control=root.querySelector(`#${id}`);if(!control)continue;const button=document.createElement("button");button.type="button";button.textContent="?";button.className="advisor-help-button";button.setAttribute("aria-label",`Пояснение: ${control.closest("label")?.textContent.split("?")[0].trim()||control.getAttribute("aria-label")||control.textContent.trim()}`);button.setAttribute("aria-expanded","false");button.setAttribute("aria-describedby",popup.id);(control.closest("label")||(control.tagName==="NAV"?control:control.parentElement)).append(button);button.addEventListener("mouseenter",()=>show(button,text));button.addEventListener("mouseleave",()=>{if(document.activeElement!==button)hide();});button.addEventListener("focus",()=>show(button,text));button.addEventListener("blur",hide);button.addEventListener("click",event=>{event.preventDefault();event.stopPropagation();show(button,text);});}
 for(const button of root.querySelectorAll("label:not(.advisor-switch) > .advisor-help-button")){const control=button.parentElement.querySelector("select,input");if(control)control.before(button);}
 document.addEventListener("keydown",event=>{if(event.key==="Escape"&&!popup.hidden){hide();event.preventDefault();event.stopImmediatePropagation();}},true);
 document.addEventListener("pointerdown",event=>{if(current&&!current.contains(event.target)&&!popup.contains(event.target))hide();},true);window.addEventListener("resize",hide);return {hide};
}
if(typeof module!=="undefined")module.exports={ADVISOR_HELP};else window.attachAdvisorHelp=attachAdvisorHelp;
