'use strict';
const fs=require('node:fs'),path=require('node:path');
const {createInstructionSet}=require('../localization/frozen-instruction-set');
const names={common:'COMMON',advisor:'ADVISOR',analyst:'ANALYST',layout:'LAYOUT',designer:'DESIGNER',reviewer:'REVIEWER'};
const wrappers=Object.freeze({
  "access": "Практический доступ: ui_design_read читает текущие документы, настройки и задания. ui_design_document сохраняет interface, preferences или документ твоей роли; ui_design_screens сохраняет крупную схему; ui_design_import регистрирует существующий файл; ui_design_assign назначает область. Для своих результатов используй только папку results внутри назначенного cwd. Остальные данные сохраняй через инструменты, не переписывай task.json и Canvas напрямую.",
  "outcome": "В конце верни outcome complete/ask/wait/error, краткую summary, resultRefs и choices (допустимы пустые списки). needsUser=true только для существенного противоречия референсов, изменения полномочий или вопроса, который обязательно адресован человеку даже при самостоятельной работе. Для проверки verdict pass/issues/unverified, для других ролей null. Complete проверяющего означает окончание прохода, а не успешную проверку. Непроверенное обозначь явно.",
  "image": "Дизайнер: когда заказана генерация изображения, используй доступный ImageGen через skill imagegen, сохрани реальный файл и зарегистрируй его. Не заменяй генерацию рисунком через код. Генерация не требуется для оформления кодом по тексту. Порученные значки — PNG, не текстовые символы, emoji, SVG или CSS-имитация. Подготовь недостающие согласованные PNG под конечный интерфейс; готовые подходящие PNG используй повторно. Запрет новой генерации не запрещает подключать готовые PNG. Если порученный значок получить нельзя, обозначь его незавершённым, не объявляй весь порученный набор готовым.",
  "generation": "Генерация может занимать несколько минут. При вызове через functions.exec используй первую строку // @exec: {\"yield_time_ms\": 120000}. Если получено Script running with cell ID, генерация ещё идёт: дождись результата через functions.wait с тем же cell_id, повторяя ожидание при новом yield. Только конечный ответ показывает наличие файла или ошибку. Не заменяй ожидание поиском файлов и не объявляй отсутствие результата, пока ячейка выполняется.",
  "delegation": "Советник: делегирование только через ui_design_delegate. Результаты поступают адресно в твой чат. Сохраняй новые пожелания в документах, выбирай и утверждай только по поручению человека либо в самостоятельном режиме. Ручная пауза принадлежит приложению, не снимай её. Рабочие вопросы независимы: не считай всю задачу завершённой из-за одного complete.",
  "recovery": "Ссылки на разделы руководства в общих правилах поясняют замысел; искать и перечитывать весь документ не нужно. Система сохраняет очередь, адреса и паузу. Если ход прервётся, приложение продолжит тот же чат после сверки прежнего результата.",
  "inspection": "HTML-проверка: корень чтения capture_project_screenshot — {{root}}. Передавай htmlPath относительно этого корня (для зарегистрированного образца — имя HTML-файла из assets без префикса assets/). PNG сохраняется только в results проверяющего; исходный проект остаётся доступным только для чтения.",
  "program": "Исследуемая программа: {{root}}",
  "taskData": "Данные задачи:\n{{context}}",
  "savedHistory": "\nСохранённая история этой роли:\n",
  "reference": "Полный {{label}}; открыть как файл только для чтения. Содержимое не обрезано.",
  "currentLabel": "текст текущего поручения",
  "amendmentLabel": "уточнения текущего поручения",
  "historyLabel": "история только этой роли",
  "readAssignment": "Прочитай полное текущее поручение: {{path}}",
  "amendment": "Уточнение: {{text}}",
  "readAmendments": "Прочитай уточнения: {{path}}",
  "historyFile": "Полная история только этой роли сохранена в {{path}}; прочитай при восстановлении контекста. Не повторяй уже выполненные действия."
});
const bodies=Object.freeze({...Object.fromEntries(Object.entries(names).map(([key,name])=>[key,fs.readFileSync(path.join(__dirname,'instructions',name+'-RU.md'),'utf8')])),...wrappers,...require('./instruction-handoff-parts')});
const native=createInstructionSet({owner:'ui-design',version:'ui-design.v1',schemaVersion:'UiDesignInstructionSet.v1',bodies,errorCode:'UI_DESIGN_INSTRUCTION_CHANGED'});
function parts(state){
 const selection=state.instructionSet??null;
 if((state.instructionSetHash??null)!==(selection?.hash??null))throw Object.assign(Error('UI Design instruction binding changed.'),{code:'UI_DESIGN_INSTRUCTION_CHANGED'});
 const read=native.resolve(selection);
 return (key,values)=>{const text=read(key);return values?text.replace(/\{\{([A-Za-z]+)\}\}/gu,(_match,slot)=>{
  if(!Object.hasOwn(values,slot))throw Object.assign(Error('Missing UI Design instruction input.'),{code:'UI_DESIGN_INSTRUCTION_CHANGED'});
  return String(values[slot]);
 }):text;};
}
function part(state,key,values){return parts(state)(key,values);}
function compose(state,role){
 if(!['advisor','analyst','layout','designer','reviewer'].includes(role))throw Error('Unknown UI Design role.');
 const read=parts(state);
 return ['common',role,'access','outcome','image','generation','delegation','recovery'].map(key=>read(key)).join('\n\n');
}
module.exports={...native,parts,part,compose};

