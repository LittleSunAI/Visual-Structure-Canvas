"use strict";
(function(){
 class AdvisorQuestionList{
  constructor({api,getState,editor,onSaved,onError}){Object.assign(this,{api,getState,editor,onSaved,onError});this.drafts=new Map();this.signature=null;}
  render(root,view=this.getState().questionView){
   if(!view){root.replaceChildren();const empty=document.createElement("div");root.append(empty);window.CanvasAdvisorLocale.bind(empty,"advisor.questions.unavailable");return;}
   const signature=JSON.stringify(view);if(this.signature===signature&&root.dataset.advisorQuestions==="true"&&root.querySelector("#advisorAddRecord"))return;
   this.signature=signature;root.replaceChildren();root.dataset.advisorQuestions="true";
   const node=(tag,cls,text)=>{const el=document.createElement(tag);el.className=cls||"";if(text!=null)el.textContent=text;return el;};
   const localized=(tag,cls,key,args={})=>{const element=node(tag,cls);window.CanvasAdvisorLocale.bind(element,key,{args});return element;};
   const add=localized("button","advisor-open-author","advisor.questions.add");add.id="advisorAddRecord";add.type="button";add.onclick=()=>this.editor.open("questions");root.append(add);
   for(const error of view.errors||[])root.append(localized("p","advisor-question-error","advisor.questions.sourceError",{error:error.message}));
   if(!view.items.length)root.append(localized("div","advisor-empty","advisor.questions.empty"));
   for(const [source,title] of [["implementation","Внедрение"],["analyst","Аналитик"],["general","Общие"]]){
    const items=view.items.filter(q=>q.source===source);if(!items.length)continue;root.append(localized("h3","advisor-question-group",source==="implementation"?"app.implementation":source==="analyst"?"advisor.analyst":"advisor.questions.general"));
    for(const question of items){
     const card=node("article","advisor-document-entry advisor-question");card.dataset.questionKey=question.questionKey;
     card.append(node("strong","",question.title),question.projectName?node("small","",question.projectName):localized("small","","advisor.generalQuestion"),node("p","",question.prompt));
     if(question.recommendation)card.append(localized("p","","advisor.questions.recommendation",{text:question.recommendation}));
     const input=node("textarea","advisor-question-input");input.rows=2;input.maxLength=6000;window.CanvasAdvisorLocale.bind(input,"advisor.questions.answerLabel",{attribute:"aria-label",args:{text:question.prompt}});input.value=this.drafts.get(question.questionKey)?.answer||"";
     input.oninput=()=>this.drafts.set(question.questionKey,{answer:input.value});
     for(const option of question.options||[]){const label=typeof option==="string"?option:option.label||option.text||option.id,button=node("button","advisor-open-author",label);button.type="button";button.onclick=()=>{input.value=label;this.drafts.set(question.questionKey,{answer:label,optionId:typeof option==="object"?option.id:null});input.focus();};card.append(button);}
     const send=localized("button","advisor-open-author advisor-question-answer","advisor.questions.answer");send.type="button";
     send.onclick=async()=>{if(!input.value.trim())return;send.disabled=true;try{await this.api.answerInboxQuestion({questionKey:question.questionKey,answer:input.value,optionId:this.drafts.get(question.questionKey)?.optionId||null});this.drafts.delete(question.questionKey);await this.onSaved();}catch(error){this.onError(`Ответ не передан: ${String(error.message||error).replace(/^Error invoking remote method '[^']+': Error: /,"")}`);await this.onSaved();}finally{if(send.isConnected)send.disabled=false;}};
     card.append(input,send);
     if(source==="general"){const edit=localized("button","advisor-open-author","advisor.questions.edit");edit.type="button";edit.onclick=()=>{const entry=this.getState().documents.questions.entries.find(e=>e.id===question.questionId);if(entry)this.editor.open("questions",entry);};card.append(edit);}
     root.append(card);
    }
   }
   if(view.cursor){const more=localized("button","advisor-open-author","advisor.questions.more");more.type="button";more.onclick=async()=>{more.disabled=true;try{const next=await this.api.readQuestions({cursor:view.cursor});this.signature=null;this.render(root,{...next,items:[...view.items,...next.items]});}catch(error){this.onError(error.message);more.disabled=false;}};root.append(more);}
  }
 }
 window.AdvisorQuestionList=AdvisorQuestionList;
})();
