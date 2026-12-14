"use strict";

const {resolve,specificationFor}=require("./instruction-parts");

const OPTIONS = Object.freeze([
  {id:"standard",title:"Стандартная инструкция",description:"Следовать назначенной роли и принятым документам."},
  {id:"evidence-first",title:"С акцентом на доказательства",description:"Явно отделять факты из файлов и наблюдений от предположений."}
]);

function resolveProjectCheckPrompt(role, promptId = "standard", instruction = "", part=resolve(null)) {
  const selected = String(promptId || "standard");
  if (!OPTIONS.some(item => item.id === selected)) throw Object.assign(new Error(`Unknown Project Checks prompt: ${selected}`), {code:"UNKNOWN_PROJECT_CHECK_PROMPT"});
  const phaseText=role==="check-advisor-preparation"?part("advisorCommon")+"\n\n"+part("advisorPreparation")
    :role==="check-advisor-findings-review"?part("advisorCommon")+"\n\n"+part("advisorReview"):"";
  const specInstruction=specificationFor(role,part);
  const emphasis = selected === "evidence-first" ? part("emphasis") : "";
  const addition=String(instruction||"").trim();
  return {promptId:selected, promptVersion:1, title:OPTIONS.find(item => item.id === selected).title, text:[phaseText,specInstruction, emphasis,addition?`${part("addition")}\n${addition}`:""].filter(Boolean).join("\n\n")};
}

module.exports = {PROJECT_CHECK_PROMPT_OPTIONS:OPTIONS, resolveProjectCheckPrompt};
