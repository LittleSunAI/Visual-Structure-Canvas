"use strict";

function unwrap(text){return String(text||"").replace(/^\uFEFF/u,"").trim().replace(/^```json\s*\n([\s\S]*?)\n```$/iu,"$1");}
function normalizeDocument(content){
  const text=Buffer.isBuffer(content)?content.toString("utf8"):String(content),unwrapped=unwrap(text);
  let value;try{value=JSON.parse(unwrapped);}catch{return {changed:false,content:Buffer.from(text),annotations:[]};}
  const annotations=[];
  function clean(item,location){
    if(!item||typeof item!=="object")return;
    if(Array.isArray(item)){item.forEach((child,index)=>clean(child,`${location}[${index}]`));return;}
    for(const [key,child] of Object.entries(item)){
      if(["note","notes"].includes(key)&&(typeof child==="string"||Array.isArray(child)&&child.every(part=>typeof part==="string"))){annotations.push({path:`${location}.${key}`,value:child});delete item[key];}
      else clean(child,`${location}.${key}`);
    }
  }
  clean(value,"document");
  const framed=unwrapped!==text.trim()||text.startsWith("\uFEFF")||/^```json/iu.test(text.trim());
  if(!framed&&!annotations.length)return {changed:false,content:Buffer.from(text),annotations};
  return {changed:true,content:Buffer.from(JSON.stringify(value,null,2)+"\n"),annotations};
}

function controlResult(result,kind){
  let value=result?.structuredOutput;
  const raw=String(result?.response||"");
  if(!value){try{value=JSON.parse(unwrap(raw));}catch{value=null;}}
  const author=kind==="PLAN_AUTHOR",key=author?"status":"verdict",valid=author?["completed","continue","blocked"]:["pass","revise","blocked"];
  // A real reviewer may give "pass: []" instead of an object. Parse only
  // the complete explicit verdict plus a JSON array; never infer acceptance
  // from prose or discard attached concerns.
  if(!value&&!author){
    const short=unwrap(raw).match(/^(pass|revise|blocked)\s*:\s*(\[[\s\S]*\])$/iu);
    if(short){
      let issues;try{issues=JSON.parse(short[2]);}catch{return null;}
      if(!Array.isArray(issues)||short[1].toLowerCase()==="pass"&&issues.length)return null;
      value={verdict:short[1].toLowerCase(),issues};
    }
  }
  let status=typeof value?.[key]==="string"?value[key].trim().toLowerCase():null;
  if(author&&status==="complete")status="completed";
  if(!status){
    const final=raw.trim().split(/\r?\n/u).at(-1)?.trim().replace(/[.!]$/u,"").toLowerCase();
    const token=final.replace(/^\*\*([a-z]+)\*\*$/u,"$1");
    if(valid.includes(token)||author&&token==="complete")status=token==="complete"?"completed":token;
  }
  if(!valid.includes(status))return null;
  const output={...(value&&typeof value==="object"&&!Array.isArray(value)?value:{}),[key]:status};
  if(!author&&output.issues!=null&&!Array.isArray(output.issues))return null;
  if(!author&&status==="pass"&&output.issues?.length)return null;
  if(!author&&Array.isArray(output.issues))output.issues=output.issues.map(issue=>typeof issue==="string"?{problem:issue}:issue);
  if(status==="blocked"&&!output.summary)output.summary=raw;
  return output;
}

function correctionFiles(issues,allowed){
  if(issues!=null&&!Array.isArray(issues))return allowed;
  const specified=(issues||[]).map(issue=>issue?.artifact).filter(value=>typeof value==="string");
  const addressed=allowed.filter(relative=>specified.includes(relative));
  // A cross-document or unaddressed concern retains the existing assignment boundary.
  return specified.length===(issues||[]).length&&addressed.length&&specified.every(relative=>allowed.includes(relative))?addressed:allowed;
}

module.exports={normalizeDocument,controlResult,correctionFiles};
