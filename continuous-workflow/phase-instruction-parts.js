'use strict';

const {createInstructionSet}=require('../localization/frozen-instruction-set');

const COMPOSITION=Object.freeze({
  "verification-on": "Дополнительные проверки по плану включены. Мыслитель должен записать отдельный раздел «Дополнительные финальные проверки» с конкретными действиями и наблюдаемыми результатами, привязанными к требованиям или функциональным группам. Не дублируй общие системные категории пустыми формулировками.",
  "verification-off": "Дополнительные проверки по плану выключены. Не создавай раздел дополнительных финальных проверок и userCheck; оставь только локальные Prescribed Checks исполнимых leaf.",
  "verification-ai": "Режим «Только ИИ»: не создавай userCheck, не проси пользователя проверять или подтверждать результат. Всё доступное проверь средствами ИИ, проекта, тестов, сборки и инструментов. Непроверяемое технически обозначь как ограничение без пользовательского окна.",
  "verification-user": "Режим «Пользователь + ИИ»: сначала выполни все доступные ИИ проверки. userCheck допустим только для конкретного действия или наблюдения, которое действительно невозможно подтвердить инструментами; укажи действие и ожидаемый результат.",
  "verification-final": "При финальной проверке учитывай относящиеся к текущей категории дополнительные проверки из плана, но не расширяй выбранный системный набор категорий.",
  "verification-categories": "# Политика проверок задачи\nВыбранные встроенные финальные категории: {categories}. Они выполняются системой независимо от текста плана. Локальная проверка шага — только проверка результата текущего leaf.",
  "verification-empty": "нет",
  "schema-exceptional": "Эта внутренняя фаза использует специальную компактную schema, необходимую координатору.",
  "schema-status": "Верни только одно поле status: complete, fix, blocked или remap. Никаких отчётных полей: факты хода, checkpoints и переходы сохраняет код Canvas.",
  "schema-result": "Верни только компактный JSON по переданной schema. Не пересказывай PartPackage: переходом управляет orchestrator по status.",
  "repair-input": "Исправь только формат последнего результата по исходной result schema. Не выполняй tools и не меняй результат.",
  "repair-result": "Верни именно {schema}; сохрани факты предыдущего результата и не выполняй новую mutation.",
  "activation-boundary": "Верни только ModelOutput.v1 по переданной API schema. Не возвращай IDs, paths, revisions, claims, receipts, changed targets или routing."
});

const contractKey=id=>'phase-'+String(id).slice(3).toLowerCase();
const autonomyKey=(prefix,mode)=>prefix+'-'+mode.toLowerCase().replaceAll('_','-');
const planKey=(mode,id)=>'plan-'+mode+'-'+id.slice(3).toLowerCase();

let frozen;
function set(){
  if(frozen)return frozen;
  const contracts=require('./prompt-contract-registry');
  const planning=require('./planning-prompt-contracts');
  const {MODE_GUARDS,AUTONOMY_CONTRACTS}=require('./workflow-prompts');
  const bodies={common:contracts.COMMON_WORKER_CONTRACT};
  for(const [name,body] of Object.entries(contracts.FAMILY_CONTRACTS))bodies['family-'+name]=body;
  for(const [id,descriptor] of Object.entries(contracts.PHASE_CONTRACTS)){
    if(id!=='PC-01')bodies[contractKey(id)]=descriptor.text;
  }
  bodies['plan-technical']=planning.PLAN_TECHNICAL_CONTRACT;
  for(const [mode,plans] of Object.entries(planning.PLANNING_PROMPTS)){
    for(const [id,body] of Object.entries(plans))bodies[planKey(mode,id)]=body;
  }
  for(const [mode,body] of Object.entries(MODE_GUARDS))bodies[autonomyKey('guard',mode)]=body;
  for(const [mode,body] of Object.entries(AUTONOMY_CONTRACTS))bodies[autonomyKey('autonomy',mode)]=body;
  Object.assign(bodies,COMPOSITION);
  frozen=createInstructionSet({owner:'smart-memory-phase',version:'1',schemaVersion:'SmartMemoryPhaseInstructionSet.v1',bodies,errorCode:'SMART_MEMORY_PHASE_INSTRUCTION_INVALID'});
  return frozen;
}

function render(part,key,args){
  return part(key).replace(/\{([a-z]+)\}/gu,(whole,name)=>Object.hasOwn(args,name)?String(args[name]):whole);
}

module.exports={
  capture:(locale,catalog)=>set().capture(locale,catalog),
  resolve:snapshot=>set().resolve(snapshot),
  sources:()=>set().sources(),
  contractKey,autonomyKey,planKey,render
};
