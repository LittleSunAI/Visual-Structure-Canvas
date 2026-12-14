"use strict";
const {ACTION_INSTRUCTION}=require("./instruction-parts");
function decode(result={}){
  const legacy=result.output&&typeof result.output==="object"&&!Array.isArray(result.output)?result.output:null;
  const text=String(result.rawText??result.response??(typeof result.output==="string"?result.output:typeof result==="string"?result:legacy?.message||""));
  const blocks=Array.from(text.matchAll(/^```canvas-autotest-actions\s*\r?\n([\s\S]*?)^```\s*$/gmu),m=>m[1]);
  let actions=legacy;
  if(blocks.length>1)throw Object.assign(new Error("Ответ содержит несколько противоречащих блоков действий. Файлы не изменены."),{code:"AUTOTEST_ACTION_INVALID",rawText:text});
  if(blocks.length){try{actions=JSON.parse(blocks[0]);}catch(_){throw Object.assign(new Error("Не удалось прочитать блок действий. Объяснение сохранено, файлы не изменены."),{code:"AUTOTEST_ACTION_INVALID",rawText:text});}}
  if(actions&&(!actions||typeof actions!=="object"||Array.isArray(actions)))throw Object.assign(new Error("Блок действий должен содержать объект."),{code:"AUTOTEST_ACTION_INVALID",rawText:text});
  for(const key of ["changes","runPaths"])if(actions?.[key]!==undefined&&!Array.isArray(actions[key]))throw Object.assign(new Error(`Некорректный список ${key}.`),{code:"AUTOTEST_ACTION_INVALID",rawText:text});
  return {text,changes:actions?.changes||[],runPaths:actions?.runPaths||[]};
}
module.exports={decode,ACTION_INSTRUCTION};
