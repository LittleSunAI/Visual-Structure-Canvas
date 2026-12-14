'use strict';

const {createInstructionSet}=require('../localization/frozen-instruction-set');
const native=require('../continuous-workflow/workflow-prompts');
const bodies={
 common:native.COMMON_MODULE,
 routing:native.ORDINARY_MODULE,
 projectMap:require('../continuous-workflow/ordinary-project-map'),
 direct:require('./ordinary-turn-instructions'),
 commentaryConcise:native.COMMENTARY_MODULES.concise,
 commentaryDetailed:native.COMMENTARY_MODULES.detailed,
 outgoing:'Папка выходных материалов этого обычного разговора для последующей явной передачи: {{path}}. Готовь в ней нужные документы и копии по поручению пользователя; сохраняй исходные материалы. Папка не расширяет выбранные права доступа.'
};
const registry=createInstructionSet({owner:'ordinary-chat',version:'ordinary-chat.v1',schemaVersion:'OrdinaryChatInstructionSet.v1',bodies,errorCode:'ORDINARY_INSTRUCTION_CHANGED'});
function render(selection,key,values={}){
 return registry.resolve(selection)(key).replace(/\{\{([a-zA-Z]+)\}\}/gu,(token,name)=>{
  if(!Object.hasOwn(values,name))throw Object.assign(Error('Missing ordinary-chat instruction parameter.'),{code:'ORDINARY_INSTRUCTION_CHANGED'});
  return String(values[name]);
 });
}
module.exports={...registry,bodies,render};
