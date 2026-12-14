'use strict';

const DETAILS=Object.freeze({
  'context-open':'--- НАЧАЛО {label} ---',
  'context-close':'--- КОНЕЦ {label} ---',
  'context-reference':'Ссылка: {reference}',
  'context-canon-file':'Прочитай полный канонический документ только для чтения: {file}\nSHA256 текста документа: {hash}\n{format} Проверка охватывает весь документ. Содержимое не обрезано и не заменено пересказом.',
  'context-canon-native':'Содержимое находится в artifact.serialized или serialized этого native revision.',
  'context-canon-text':'Это полный текстовый файл.',
  'context-optional-missing':'Не передан необязательный документ {field}.',
  'context-optional-unreadable':'Не удалось открыть необязательный документ {field}.',
  'context-protected-missing':'Защищённый путь пока не содержит читаемого файла: {path}.',
  'context-tech-unreadable':'Не удалось открыть необязательный для текущего шага TECH-документ {path}.',
  'context-tech-changed':'TECH-документ изменился после принятия: {path}. Передана текущая редакция.',
  'context-tech-missing':'{document}: документ не найден.',
  'context-tech-heading-missing':'Заголовок не найден. Полный доступный документ:\n{body}',
  'context-plan-tech-index':'PLAN TECH REFERENCES (document и headings копировать буквально; этот машинный индекс главнее пересказа в issue)',
  'context-tech-draft-empty':'EMPTY: автор пока не создал TECH-документ.',
  'context-verification-draft-empty':'EMPTY: документ отсутствует.',
  'context-verification-headings-empty':'Нет однозначных заголовков; проверяющий должен оценить доступные материалы.',
  'context-verification-tech-index':'VERIFICATION TECH REFERENCES (копировать document и headings буквально; абсолютные пути из списка файлов здесь запрещены)',
  'context-plan-group-missing':'PLAN.json пока не содержит читаемую запись для {path}.',
  'context-plan-package':'Native package is PLAN.json and only its declared ordered groups. Other live drafts are retained for history/read access, not included in this package: {outside}. Invalid map entries and missing declared files still require correction.',
  'context-plan-package-none':'none',
  'context-live-plan-empty':'EMPTY: назначенный файл отсутствует.',
  'context-spec-file':'Полный неизменяемый документ доступен только для чтения: {file}\nSHA256 текста документа: {hash}\nПрочитай serialized этого native revision для назначенной работы. Содержимое не обрезано и не заменено пересказом.',
  'context-executor-local-handoff':'Здесь complete — передача выполненной доступной работы и её фактических ограничений обязательному местному проверяющему, не pass и не завершение проекта. Открытые замечания, ресурсы и итоговые POST сохраняются. Если исправление требует изменения readonly TECH/PLAN/SPEC или запрещённого участка, закончи доступную работу, явно передай точные ссылки и неуспешные проверки в summary/reason; проверяющий возвращает обычный revise владельцу ошибочного канона. Не выдавай нерешённое за исправленное. continue используется для оставшейся работы твоего назначения и сразу повторно запускает тебя; им нельзя ждать решения другого владельца или бесконечно возвращать один scope conflict.',
  'context-local-check-owners':'Проверяй результат назначенного шага. Итоговые POST запускаются после локальных проверок, не являются их предварительным условием. Если ошибка именно в принятом TECH/PLAN/SPEC, верни обычный revise и в существующем issue.scope укажи точную ссылку ошибочного документа из списка ниже (можно добавить #раздел); Canvas направит такое замечание владельцу канона. Замечания продукта оставляй с областью продукта; отсутствие будущего POST не доказывает дефект продукта. Не подменяй evidence и не объявляй общую приёмку.\n{references}',
  'context-material-invalid':'Необязательный материал имеет недопустимый путь: {material}.',
  'context-material-outside':'Необязательный материал выходит за корень проекта: {material}.',
  'context-material-missing':'Необязательный материал не найден: {material}.'
});

const PARAMETER_SLOTS=Object.freeze(Object.fromEntries(Object.entries(DETAILS).flatMap(([key,body])=>{
 const names=[...new Set([...body.matchAll(/\{([A-Za-z]+)\}/gu)].map(match=>match[1]))].sort();
 return names.length?[[key,names]]:[];
})));

module.exports={DETAILS,PARAMETER_SLOTS};
