"use strict";
const fs=require("fs/promises"),path=require("path"),crypto=require("crypto");
const INLINE_FIELD_BYTES=16*1024,INLINE_TOTAL_BYTES=48*1024;
const bytes=value=>Buffer.byteLength(JSON.stringify(value),"utf8");
function modelJob(job){
  const {settingsSnapshot,...visible}=job;
  if(job.evidence){const {usage,recordedAt,threadId,turnId,...evidence}=job.evidence;visible.evidence=evidence;}
  return visible;
}

// Readable delivery copies stay in the native task, outside the worker's writable role directory.
// No truncation, extra scheduler, model-authored receipt or mandatory scope form.
async function buildUiRoleContext({store,state,role,job=null,sources=[],workingPreviews=null,fullTask=false}){
  const part=require('./instruction-parts').parts(state);
  if(job?.scope){
    state=require("./job-scope").scopedState(state,job.scope);
    sources=sources.filter(m=>!m.screenId||m.screenId===job.scope.screenId&&(!job.scope.partIds.length||!m.partId||job.scope.partIds.includes(m.partId)));
    if(workingPreviews)workingPreviews=workingPreviews.filter(p=>!p.screenId||p.screenId===job.scope.screenId);
    const documents={preferences:state.documents.preferences,interface:state.documents.interface};
    for(const document of ["analyst","layout","designer","reviewer",role]){
      const owner=[...state.jobs].reverse().find(j=>j.scope?.screenId===job.scope.screenId&&j.documents?.[document]);
      if(owner)documents[document]={sourcePath:await store.within(state.taskId,owner.documents[document].relativePath),sha256:owner.documents[document].sha256,basis:owner.documents[document].basis,jobId:owner.id};
    }
    state.documents=documents;
  }
  let remaining=INLINE_TOTAL_BYTES;
  const readablePaths=[store.taskRoot(state.taskId)];
  async function valueOrReference(value,label){
    if(value===undefined)return undefined;
    const size=bytes(value);
    if(size<=INLINE_FIELD_BYTES&&size<=remaining){remaining-=size;return value;}
    const body=typeof value==="string"?value:JSON.stringify(value,null,2),hash=crypto.createHash("sha256").update(body,"utf8").digest("hex"),extension=typeof value==="string"?".txt":".json";
    const file=await store.within(state.taskId,`deliveries/${role}/${hash}${extension}`);
    const existing=await fs.readFile(file,"utf8").catch(e=>e.code==="ENOENT"?null:Promise.reject(e));
    if(existing!==null&&existing!==body)throw new Error("Сохранённый контекст доставки изменился.");
    if(existing===null)await store.atomic(file,body);
    readablePaths.push(file);
    return {sourcePath:file,sha256:hash,bytes:Buffer.byteLength(body,"utf8"),description:part('reference',{label})};
  }
  const instruction=job?await valueOrReference(String(job.text||""),part('currentLabel')):null;
  const amendments=job?await valueOrReference(job.amendments||[],part('amendmentLabel')):null;
  const data={taskId:state.taskId,title:state.title,role,taskRoot:store.taskRoot(state.taskId),phase:state.phase,hold:state.hold};
  const fields={settings:state.settings,documents:state.documents,screens:state.screens,currentAssembly:state.currentAssembly,themes:state.themes||[],workingPreviews:workingPreviews||state.workingPreviews||[],implementation:state.implementation||null,materials:sources.length?sources:state.materials,openQuestions:state.questions.filter(q=>q.status==="open"),jobs:fullTask?state.jobs.map(modelJob):state.jobs.filter(j=>!["complete","error"].includes(j.status)).map(j=>({id:j.id,role:j.role,text:j.text,status:j.status})),...(fullTask?{demonstrations:state.demonstrations,receipts:state.receipts}:{})};
  if(state.plan)fields.plan=state.plan;
  if(job?.scope)fields.scope=job.scope;
  for(const [name,value] of Object.entries(fields))data[name]=await valueOrReference(value,name);
  const history=await valueOrReference(state.chats[role].messages,part('historyLabel'));
  if(fullTask)data.chatHistory=history;
  const instructionText=typeof instruction==="string"?instruction:instruction?part('readAssignment',{path:instruction.sourcePath}):"";
  const amendmentText=Array.isArray(amendments)?amendments.map(item=>part('amendment',{text:item.text})).join("\n"):amendments?part('readAmendments',{path:amendments.sourcePath}):"";
  const historyText=Array.isArray(history)?history.map(item=>`${item.role}: ${item.text}`).join("\n"):part('historyFile',{path:history.sourcePath});
  return {data,instructionText,amendmentText,historyText,readablePaths:[...new Set(readablePaths)],contextText:JSON.stringify(data)};
}
module.exports={buildUiRoleContext,INLINE_FIELD_BYTES,INLINE_TOTAL_BYTES};
