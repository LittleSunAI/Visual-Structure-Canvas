'use strict';

// The text of activeRules and every selector are supplied separately as JSON.
const {bodyHash,InstructionCatalog}=require('../../localization/instruction-catalog');
const body='ТЕКУЩИЕ ПОСТОЯННЫЕ ПРАВИЛА CANVAS. Это полный актуальный набор для данного обращения, а не добавление к старому набору. Применяй ТОЛЬКО тексты записей activeRules ниже. ВСЕ ранее переданные постоянные пользовательские правила Canvas, которых нет в activeRules, отменены для текущего обращения — даже если они остались в истории или в твоих прежних ответах. Не восстанавливай и не выполняй отменённые правила. При пустом activeRules постоянных пользовательских правил нет. Собственная инструкция роли, технические права, схемы ответов, JSON-ключи, имена инструментов и файлов сохраняются; этот набор не расширяет полномочия.';
const source=Object.freeze({promptId:'project-platform.user-rules-envelope.v1',version:'1',body,hash:bodyHash(body),isDefault:true});
let catalog;
function envelope(locale='ru'){
  if(locale==='ru')return body;
  catalog??=new InstructionCatalog();
  return catalog.resolve(source,{locale}).body;
}
module.exports={source,envelope};
