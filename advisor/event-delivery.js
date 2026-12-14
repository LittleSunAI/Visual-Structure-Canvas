'use strict';
// Installed App Server's TurnStartParams accepts input, not toolOutput. Keep
// the event in model-visible data and retain its non-human origin in Canvas.
function eventInput(payload,{instructionSet=null}={}){return [{type:'text',text:require('./instructions').conversationInstructions.resolve(instructionSet)('eventInput')+JSON.stringify(payload),text_elements:[]}];}
function eventSummary(event){
 const names={'project-workflow':'Внедрение','project-autotests':'Автотесты','ui-design':'UI-дизайн','idea-architect':'Проработка идей','project-check':'Проверка проекта','project-logging':'Логирование','project-cleanup':'Очистка проекта','project-content':'Наполнение','experimental-testing':'Тестирование','advisor-analysis':'Личный Аналитик'};
 const states={completed:'работа завершена',error:'требуется внимание',question:'ожидается ответ',paused:'обновлено состояние паузы',stopped:'обновлено состояние остановки',stage:'обновлён этап работы',reminder:'сработало напоминание','analysis-result':'ответ готов'};
 return `${names[event.source]||'Фоновая работа'}: ${states[event.type]||'состояние обновлено'}.`;
}
module.exports={eventInput,eventSummary};
