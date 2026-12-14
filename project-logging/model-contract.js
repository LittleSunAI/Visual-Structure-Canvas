"use strict";
const {MODEL_INSTRUCTIONS,loggingInstructionParts}=require("./instruction-parts");
function places(role,payload){return role==="loggingAnalyzer"?(payload.inventory?.files||[]).flatMap(file=>(file.symbols||[]).map(symbol=>({...symbol,path:file.path}))):payload.plan?.candidates||[];}
function handoff(role,payload,instructionSet=null){
  const part=loggingInstructionParts(instructionSet),rows=places(role,payload);
  const parts=[part("assignment",{role}),part("untrusted")];
  if(rows.length){
    parts.push(part("places"),part(role==="loggingAnalyzer"?"scanner":"review"),
      ...rows.map((item,index)=>part("line",{
        index:index+1,path:item.path,line:item.line,name:item.name,
        classification:item.category?` [${item.category}, ${item.level}]`:""
      })));
  }
  if(role==="loggingAnalyzer"&&payload.existingLogs?.length){
    parts.push(part("existing"),...payload.existingLogs.map((item,index)=>
      `C${index+1}. ${item.path}:${item.line} — ${item.source}, ${item.ownership}, ${item.state}; ${part(item.convertible?"convertible":"notConvertible")}\n${item.callText}`
    ));
  }
  const context=JSON.parse(JSON.stringify(payload));
  if(context.inventory?.files)context.inventory.files=context.inventory.files.map(({symbols,...rest})=>rest);
  if(role==="loggingAnalyzer")delete context.existingLogs;
  parts.push(part("context"),JSON.stringify(context,null,2));
  return parts.join("\n\n");
}
function explicitVerdict(line){const value=String(line).trim().replace(/^[#*\s]+|[*\s]+$/g,'').replace(/^(?:итог|verdict|результат)\s*:\s*/i,'').toUpperCase().replace(/^(PASS|REJECT|FAIL|EVIDENCE_GAP)(?:\*\*|__)(?=$|\s|:)/u,'$1');return value.match(/^(PASS|REJECT|FAIL|EVIDENCE_GAP)(?:$|(?:\s+[—–-]\s+|:\s+).+)$/u)?.[1]||null;}
function decode(role,result,payload){
  let raw=typeof result==="string"?result:result?.rawText??result?.response??null,object=result?.output??(result&&typeof result==="object"&&!raw?result:null);
  if(raw!==null&&typeof raw!=="string")raw=JSON.stringify(raw);
  if(!object&&raw){const fenced=raw.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1]||raw;try{const parsed=JSON.parse(fenced);if(parsed&&typeof parsed==="object"&&!Array.isArray(parsed))object=parsed;}catch(_){}}
  const text=raw??(object?JSON.stringify(object,null,2):""),first=text.split(/\r?\n/).map(line=>line.trim().replace(/^[#*\s]+|[*\s]+$/g,"")).find(Boolean)||"",verdict=explicitVerdict(first)||first.replace(/^(?:итог|verdict|результат)\s*:\s*/i,"").toUpperCase(),declared=[...new Set(text.split(/\r?\n/).map(explicitVerdict).filter(Boolean))],conflicting=declared.length>1||typeof object?.verdict==="string"&&declared.length>0&&!declared.includes(object.verdict.toUpperCase()),rows=places(role,payload),unresolved=[];
  if(role==="loggingAdvisor"){const message=object?.message??text;if(typeof message!=="string"||!message.trim())return {text,usable:false,reason:"Советчик не вернул ответ."};return {text,usable:true,output:{message}};}
  if(role==="loggingAnalyzer"){
    if(Array.isArray(object?.assignments)||Array.isArray(object?.conversions))return {text,usable:true,output:{summary:typeof object.summary==="string"?object.summary:text,assignments:object.assignments||[],conversions:object.conversions||[],unsupported:Array.isArray(object.unsupported)?object.unsupported:[]}};
    const assignments=[],conversions=[];
    for(const line of text.split(/\r?\n/)){const match=line.match(/^\s*\|?\s*C(\d+)\s*\|\s*([^|]+)\s*\|\s*(essential|normal|detailed|complete)\s*(?:\|\s*(.*))?\|?\s*$/i);if(!match)continue;const item=payload.existingLogs?.[Number(match[1])-1];if(!item){unresolved.push(line);continue;}conversions.push({catalogId:item.catalogId,category:match[2].trim(),level:match[3].toLowerCase(),reason:(match[4]||"").replace(/\|\s*$/,"").trim()});}
    for(const line of text.split(/\r?\n/)){const match=line.match(/^\s*\|?\s*P?(\d+)\s*\|\s*([^|]+)\s*\|\s*(essential|normal|detailed|complete)\s*(?:\|\s*(.*))?\|?\s*$/i);if(!match)continue;const item=rows[Number(match[1])-1];if(!item){unresolved.push(line);continue;}assignments.push({path:item.path,name:item.name,line:item.line,category:match[2].trim(),level:match[3].toLowerCase(),reason:(match[4]||"").replace(/\|\s*$/,"").trim()});}
    return {text,usable:assignments.length>0||conversions.length>0||/^NO_POINTS(?:\b|$)/im.test(text),reason:"Ответ не содержит однозначно выбранных реальных мест.",output:{summary:text,assignments,conversions,unsupported:unresolved}};
  }
  if(role==="loggingPlanReviewer"){
    if(Array.isArray(object?.rejected)){const rejected=[],seen=new Set();let valid=!conflicting;for(const issue of object.rejected){const addressed=typeof issue?.pointId==='string'||typeof issue?.path==='string'&&typeof issue?.name==='string'&&Number.isSafeInteger(issue?.line),matches=addressed?rows.filter(item=>(issue.pointId===undefined||issue.pointId===item.pointId)&&['path','name','line'].every(key=>issue[key]===undefined||issue[key]===item[key])):[],item=matches[0],key=item&&JSON.stringify([item.pointId,item.path,item.name,item.line]);if(matches.length!==1||typeof issue.reason!=='string'||!issue.reason.trim()||seen.has(key)){valid=false;continue;}seen.add(key);rejected.push({...item,reason:issue.reason});}const tag=typeof object.verdict==='string'?object.verdict.toUpperCase():null;if(tag!==null&&!(tag==='PASS'&&!rejected.length||tag==='REJECT'&&rejected.length))valid=false;return {text,usable:valid,reason:'Нет однозначного итога проверки плана или замечания не привязаны к местам.',output:{summary:object.summary||text,rejected,warnings:Array.isArray(object.warnings)?object.warnings:[]}};}
    const rejected=[];for(const line of text.split(/\r?\n/)){const match=line.match(/^\s*REJECT\s+P?(\d+)\s*:\s*(.*)$/i);if(!match){if(/^\s*REJECT\b/i.test(line)&&!/^\s*REJECT\s*$/i.test(line))unresolved.push(line);continue;}const item=rows[Number(match[1])-1];if(!item||!match[2].trim()){unresolved.push(line);continue;}rejected.push({pointId:item.pointId,path:item.path,name:item.name,line:item.line,reason:match[2]});}
    const valid=!conflicting&&(verdict==="PASS"&&rejected.length===0&&unresolved.length===0||verdict==="REJECT"&&rejected.length>0&&unresolved.length===0);
    return {text,usable:valid,reason:"Нет однозначного итога проверки плана или замечания не привязаны к местам.",output:{summary:text,rejected,warnings:unresolved}};
  }
  const selected=conflicting?"EVIDENCE_GAP":typeof object?.verdict==="string"?object.verdict.toUpperCase():verdict,findings=object&&Object.hasOwn(object,'findings')?(Array.isArray(object.findings)?object.findings:null):[],contradiction=selected==='PASS'&&(findings===null||findings.length>0);
  return {text,usable:true,output:{verdict:contradiction?'EVIDENCE_GAP':["PASS","FAIL","EVIDENCE_GAP"].includes(selected)?selected:"EVIDENCE_GAP",...(contradiction?{recordedVerdict:selected}:{}),summary:object?.summary||text,findings}};
}
function recordedHandoffInput(turn,instructionSet){
  if((turn.instructionSetHash??null)!==(instructionSet?.hash??null))return null;
  if(typeof turn.requestText!=="string"||Buffer.byteLength(turn.requestText,"utf8")>2*1024*1024)return null;
  const part=loggingInstructionParts(instructionSet),marker="\n\n"+part("context")+"\n\n";
  const index=turn.requestText.indexOf(marker);
  return index<0?null:JSON.parse(turn.requestText.slice(index+marker.length));
}
function capturedLoggingInput(turn,{inventory=null,instructionSet=null}={}){
  if(!["loggingAdvisor","loggingPlanReviewer","loggingVerifier"].includes(turn?.role))return null;
  try{
    const input=recordedHandoffInput(turn,instructionSet);
    if(!input)return null;
    if(turn.role==="loggingPlanReviewer"&&inventory)input.inventory=inventory;
    if(handoff(turn.role,input,instructionSet)!==turn.requestText)return null;
    const keyed=JSON.parse(JSON.stringify(input));
    if(turn.role!=="loggingAdvisor"&&keyed.verificationEvidence)delete keyed.verificationEvidence.capturedAt;
    return require("./scanner").sha(JSON.stringify(keyed))===turn.inputHash?input:null;
  }catch{return null;}
}
// Read only the exact saved handoff. Never infer the original user request
// from a rendered label or from the current language preference.
function capturedAdvisorRequest(turn,chat=[],{instructionSet=null}={}){
  if(turn?.role!=="loggingAdvisor")return null;
  const input=capturedLoggingInput(turn,{instructionSet});
  if(!input||typeof input.text!=="string"||typeof input.messageId!=="string")return null;
  const accepted=chat.filter(message=>message.role==="user"&&message.messageId===input.messageId);
  if(accepted.length!==1||accepted[0].text!==input.text)return null;
  return {source:"native-logging-handoff",text:input.text,messageId:input.messageId,inputHash:turn.inputHash};
}
module.exports={MODEL_INSTRUCTIONS,handoff,decode,places,capturedAdvisorRequest,capturedLoggingInput};
