"use strict";

const CLASSIFICATIONS=new Set(["CAUSED_BY_CLEANUP","INCOMPLETE_CLEANUP","EVIDENCE_GAP","PREEXISTING","OUT_OF_SCOPE_OBSERVATION","SAFETY_BLOCK"]);
const REPLY_INSTRUCTIONS={
  cleanupAdvisor:"Отвечай обычным текстом. Не нужны JSON, поле message или обязательные разделы. Объясняй только известные факты; обсуждение не запускает изменения.",
  cleanupExecutor:"После работы коротко объясни обычным текстом, что фактически изменено и проверено. Не заполняй JSON-анкету. Факт выполнения определяет хост по файлам и проверкам.",
  cleanupAnalyzer:"Дай понятное пояснение обычным текстом. Только решения запиши отдельными строками: ADMIT candidateId | обоснование с проверяемыми фактами; DEFER candidateId | причина; PROTECT candidateId | причина. Используй точные candidateId из задания. ADMIT без доказательства не принимается. Новую находку можно записать: DISCOVERY | существующий путь | категория | отдельное название находки | delete/edit-required/manifest-update/protected-review | причина | доказательство. Не заполняй пустые разделы/массивы, JSON не требуется.",
  cleanupSafetyReviewer:"Ответь коротко обычным текстом. Решения по кандидатам — отдельными строками ADMIT candidateId | обоснование с проверяемыми фактами, DEFER candidateId | причина или PROTECT candidateId | причина. Доказательство можно привести прямо в обосновании, отдельное поле не требуется. Точные candidateId обязательны только для решения, не для обычного комментария. Неподтверждённое удаление не допускается. JSON не нужен.",
  cleanupExecutionSpecifier:"В первой строке PASS, если выданная хостом спецификация соответствует допущенным кандидатам, или REJECT, если нет. allowedPaths ограничивает операции исполнителя очистки. Воспроизводимые результаты команд проверки (dist/build/coverage/cache и штатные bin/obj для .NET) хост учитывает отдельно и не переносит как несогласованные изменения исходников; наличие таких команд само по себе не расширяет область очистки. Остальные изменения вне области запрещены. Далее обычным текстом объясни конкретную причину. Не переписывай готовую спецификацию и не заполняй JSON.",
  cleanupVerificationPlanner:"Дополнительные проверяемые сценарии объясни обычным текстом. Если их нет, так и скажи. Это рекомендации независимому проверяющему; они не выдаются за исполненные команды. JSON не нужен.",
  cleanupBatchVerifier:"Первая строка — PASS, REPLAN, ROLLBACK или EVIDENCE_GAP. Затем обычным текстом объясни фактические доказательства и находки. При необходимости классифицируй находку строкой CLASSIFICATION | критерий | проблема | доказательство, где CLASSIFICATION — один из типов инструкции роли. Не заполняй JSON или пустые обязательные разделы. Без явного результата подтверждения нет.",
  cleanupFinalVerifier:"Первая строка — PASS, REPLAN, ROLLBACK или EVIDENCE_GAP. Затем объясни доказательства и ограничения обычным текстом. checkArtifacts — отдельные воспроизводимые результаты проверочных команд; они не входят в перенос изменений исходников. Проверь их назначение по фактам и не требуй допускать их как кандидатов очистки. Не путай их с несогласованной правкой исходников. При необходимости строка CLASSIFICATION | критерий | проблема | доказательство. Не заполняй JSON и пустые обязательные разделы. Неопределённость не означает PASS.",
  cleanupReconciler:"Первая строка — UNCHANGED, UNRELATED, INTERSECTING, GLOBAL_CONTRACT или UNKNOWN. Далее поясни конкретные факты обычным текстом. Не нужен JSON; неизвестное пересечение не даёт разрешения записи."
};
function legacyObject(text){
  const inputs=[text.trim(),...Array.from(text.matchAll(/```(?:json)?\s*([\s\S]*?)```/giu),match=>match[1].trim())];
  for(const input of inputs)try{const value=JSON.parse(input);if(value&&typeof value==="object"&&!Array.isArray(value))return value;}catch(_){}
  return null;
}
function decode(role,result={}){
  const structured=result.output&&typeof result.output==="object"?result.output:null;
  const text=String(result.rawText||result.response||(!structured&&typeof result.output==="string"?result.output:"")||"");
  const legacy=structured||legacyObject(text);
  // Existing structured turns and sessions remain readable.
  if(legacy)return {text:text||JSON.stringify(legacy),output:legacy};
  const lines=text.trim().split(/\r?\n/u),first=(lines[0]||"").replace(/^#+\s*|^\*\*|\*\*$/gu,"").trim(),summary=text.trim();
  if(role==="cleanupAdvisor")return {text,output:{message:summary}};
  if(role==="cleanupExecutor")return {text,output:{summary}};
  if(role==="cleanupVerificationPlanner")return {text,output:{summary,additionalChecks:summary?[summary]:[]}};
  if(role==="cleanupExecutionSpecifier")return {text,output:{verdict:/^PASS$/u.test(first)?"PASS":"REJECT",summary,operations:[]}};
  if(role==="cleanupReconciler")return {text,output:{classification:/^(UNCHANGED|UNRELATED|INTERSECTING|GLOBAL_CONTRACT|UNKNOWN)$/u.test(first)?first:"UNKNOWN",summary}};
  if(role==="cleanupBatchVerifier"||role==="cleanupFinalVerifier"){
    const verdict=/^(PASS|REPLAN|ROLLBACK|EVIDENCE_GAP)$/u.test(first)?first:"EVIDENCE_GAP",findings=[];
    for(const line of lines){
      const [token,criterion,message,...proof]=line.split("|").map(value=>value.trim()),classification=token.toUpperCase();
      if(CLASSIFICATIONS.has(classification)&&criterion&&message)findings.push({classification,criterion,message,evidence:proof.filter(Boolean)});
      else if(line.includes("|")&&/^[A-Z][A-Z0-9_]*$/u.test(classification))findings.push({classification:"EVIDENCE_GAP",criterion:criterion||"classification",message:"Неясная или неполная классификация: "+token,evidence:[line]});
    }
    return {text,output:{verdict,summary,findings}};
  }
  const findings=[],discoveries=[];
  for(const line of lines){
    const decision=line.trim().replace(/^[-*]\s+/u,"").match(/^(ADMIT|DEFER|PROTECT)\s+`?(candidate-[a-z0-9-]+)`?\s*\|\s*(.*)$/iu);
    if(decision){const [,token,candidateId,rest]=decision,classification=token.toUpperCase(),[reason,...proof]=rest.split("|").map(value=>value.trim()),evidence=proof.filter(Boolean);if(classification!=="ADMIT"||reason)findings.push({candidateId,classification,reason,evidence:evidence.length?evidence:reason?[reason]:[]});continue;}
    if(role==="cleanupAnalyzer"&&line.trim().startsWith("DISCOVERY |")){
      const [,file,category,kind,operationType,reason,...proof]=line.split("|").map(value=>value.trim());
      if(file&&category&&kind&&reason&&["delete","edit-required","manifest-update","protected-review"].includes(operationType))discoveries.push({path:file,category,kind,operationType,reason,evidence:proof.some(Boolean)?proof.filter(Boolean):[reason]});
    }
  }
  return {text,output:{summary,findings,discoveries}};
}
module.exports={REPLY_INSTRUCTIONS,decode};
