"use strict";
const crypto=require("node:crypto");
const {entryScope}=require("./working-documents-service");
const fail=(code,message)=>{throw Object.assign(new Error(message),{code});};
const key=address=>`question:${crypto.createHash("sha256").update(JSON.stringify(address)).digest("hex")}`;
// A view of existing owners, never a second question store or execution queue.
class AdvisorQuestionViewService{
 constructor({runtime,clock=Date.now}){this.runtime=runtime;this.clock=clock;}
 async list({projectId=null,cursor=null,limit=10}={}){
  const runtime=this.runtime,[roots,questions,assignments]=await Promise.all([runtime.liveProjectRoots(),runtime.documents.get("questions"),runtime.documents.get("assignments")]);
  const projects=new Map(roots.map(p=>[p.projectId,p])),items=[],errors=[];
  const visible=id=>(!id||projects.has(id))&&(!projectId||!id||id===projectId);
  const add=(source,owner,question,revision,scope,title)=>{
   const address={source,owner,questionId:question.questionId||question.id,revision};
   const recommendation=question.recommendation||(question.options||[]).find(o=>o.id===question.recommendedOptionId)?.label||question.recommendedOptionId||null;
   items.push({questionKey:key(address),source,questionId:address.questionId,questionRevision:revision,projectId:scope.projectId||null,projectName:projects.get(scope.projectId)?.name||null,workItemId:scope.workItemId||null,assignmentId:source==="analyst"?owner:null,title:title||question.title||"Вопрос",prompt:question.prompt||question.text||question.formulation||question.title||"Вопрос",options:question.options||[],recommendation,...(source==="general"?{documentRevision:revision}:{}),...(typeof owner==="object"?{nativeOwner:owner}:{})});
  };
  for(const entry of questions.entries||[]){const scope=entryScope(entry);if(entry.state==="open"&&!entry.archivedAt&&visible(scope.projectId))add("general","questions",entry,questions.revision,scope);}
  await Promise.all((assignments.entries||[]).map(async entry=>{
   if(!visible(entry.projectId))return;
   if(entry.kind==="assistant-preparation"&&entry.state==="accepted"&&entry.accountGeneration===runtime.accountGeneration()){
    const provider=runtime.canvasBridge?.launchAdapters?.[entry.toolId];if(provider?.readQuestions)try{for(const value of await provider.readQuestions(entry.receipt))add(entry.toolId,value.owner,value.question,value.revision,{projectId:entry.projectId},entry.title);}catch(error){errors.push({source:entry.toolId,projectId:entry.projectId,message:String(error.message||error)});}
   }
   if(entry.kind==="advisor-analysis"&&entry.mode==="direct"&&!["completed","stopped","cancelled"].includes(entry.state)&&entry.pendingQuestion?.status==="open")add("analyst",entry.id,entry.pendingQuestion,entry.pendingQuestion.questionRevision,entry,entry.title);
   if(entry.kind==="work-item"&&entry.launchResult?.taskId){
    try{if(!runtime.activity)throw new Error("Источник внедрения временно недоступен.");const state=await runtime.activity.read(entry.id),question=state.run?.pendingQuestion;
     if(question&&(!question.status||question.status==="open")&&!["COMPLETED","STOPPED","CANCELLED"].includes(state.run?.status))add("implementation",entry.id,question,question.questionRevision,{projectId:entry.projectId,workItemId:entry.id},entry.title);
    }catch(error){errors.push({source:"implementation",workItemId:entry.id,projectId:entry.projectId||null,message:String(error.message||error)});}
   }
  }));
  items.sort((a,b)=>a.source.localeCompare(b.source)||a.questionKey.localeCompare(b.questionKey));
  const offset=cursor==null?0:Number(cursor),size=Math.max(1,Math.min(200,Number(limit)||200));
  if(!Number.isSafeInteger(offset)||offset<0)fail("ADVISOR_QUESTION_CURSOR_INVALID","Перечитайте список вопросов с начала.");
  return {items:items.slice(offset,offset+size),total:items.length,cursor:offset+size<items.length?String(offset+size):null,errors};
 }
 async answer({questionKey,answer,optionId=null,approved=false,acceptOnly=false,actor=null}={}){
  if(typeof approved!=="boolean")fail("ADVISOR_ANSWER_INVALID","Подтверждение ответа должно быть логическим значением.");
  const text=String(answer||"").trim();if(!text||text.length>6000)fail("ADVISOR_ANSWER_INVALID","Нужен ответ не длиннее 6 000 символов.");
  // Freshly resolve the complete address before invoking the authoritative owner.
  let cursor=null,question,errors=[];do{const page=await this.list({cursor});question=page.items.find(q=>q.questionKey===questionKey);cursor=page.cursor;errors.push(...page.errors);}while(!question&&cursor);
  if(!question&&errors.length)fail("ADVISOR_QUESTION_SOURCE_UNAVAILABLE","Источник вопроса недоступен. Обновите список и повторите ответ.");
  if(!question)fail("ADVISOR_QUESTION_STALE","Вопрос изменился или уже закрыт. Обновите список перед ответом.");
  if(approved&&actor?.assertCurrent)await this.runtime.canvasBridge.confirmProjectAction?.(actor,{action:"Передать ответ пользователя",projectId:question.projectId,targetId:questionKey,title:question.title,details:question.prompt+"\n\n"+text});
  if(question.source==="implementation")return this.runtime.activity.answer({workItemId:question.workItemId,questionId:question.questionId,questionRevision:question.questionRevision,answer:text,optionId,approved});
  if(question.source==="analyst")return this.runtime.direct.answer({assignmentId:question.assignmentId,questionId:question.questionId,questionRevision:question.questionRevision,answer:text,approved,acceptOnly});
  const provider=this.runtime.canvasBridge?.launchAdapters?.[question.source];if(provider?.answerQuestion){if(approved!==true)fail("ADVISOR_USER_ANSWER_REQUIRED","Этот вопрос ожидает ответа человека.");return provider.answerQuestion(question,text,{actor});}
  if(approved!==true)fail("ADVISOR_USER_ANSWER_REQUIRED","На общий вопрос отвечает пользователь.");
  const result=await this.runtime.documents.store("questions").update(question.documentRevision,current=>{
   const entry=current.entries.find(e=>e.id===question.questionId);if(!entry||entry.state!=="open"||entry.archivedAt)fail("ADVISOR_QUESTION_STALE","Этот вопрос уже закрыт.");
   entry.state="answered";entry.answer=text;entry.answeredAt=new Date(this.clock()).toISOString();return current;
  }).catch(error=>{if(error.code==="STALE_REVISION")fail("ADVISOR_QUESTION_STALE","Вопросы изменились. Обновите список перед ответом.");throw error;});
  this.runtime.publish();return {answered:true,source:"general",questionId:question.questionId,revision:result.revision};
 }
 async readForModel({questionKey=null,textOffset=0,...query}={}){
  const offset=Math.max(0,Number(textOffset)||0);let view;
  if(questionKey){let cursor=null;do{view=await this.list({...query,cursor});const found=view.items.find(q=>q.questionKey===questionKey);if(found){view={...view,items:[found],cursor:null};break;}cursor=view.cursor;}while(cursor);if(!view.items.some(q=>q.questionKey===questionKey))fail("ADVISOR_QUESTION_STALE","Этот вопрос больше не найден. Перечитайте список.");}
  else view=await this.list({...query,limit:query.limit||3});
  return {...view,items:view.items.map(q=>({...q,prompt:q.prompt.slice(offset,offset+1000),textOffset:offset,textLength:q.prompt.length,nextTextOffset:offset+1000<q.prompt.length?offset+1000:null}))};
 }
}
module.exports={AdvisorQuestionViewService};
