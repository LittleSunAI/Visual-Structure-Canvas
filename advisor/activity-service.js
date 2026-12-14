"use strict";

const crypto=require("node:crypto");

const digest=value=>crypto.createHash("sha256").update(String(value),"utf8").digest("hex");
function activityError(code,message){return Object.assign(new Error(message),{code});}

// Project Center remains the source of the task card, run and journal. This
// adapter only resolves an advisor work item to the same address used by the UI.
class AdvisorActivityService{
  constructor({runtime,projectCenter,continuationStore}={}){this.runtime=runtime;this.projectCenter=projectCenter;this.continuationStore=continuationStore;}
  async threads(workItemId){return this.withSession(workItemId,async(address,sessionId)=>{
    const detail=await this.projectCenter.detail(sessionId,address.taskId);
    if(detail.run?.runId!==address.runId)throw activityError("ADVISOR_RUN_NOT_FOUND","Запуск больше не найден.");
    const threads=[];
    for(const work of detail.run.workItems||[]){
      const key={projectId:address.projectId,runId:address.runId,workItemId:work.workItemId};
      const continuation=await this.continuationStore?.readContinuation({...key,includeBaseline:false});
      // The scheduler removes a continuation after DONE; its accepted turn
      // receipt remains the authoritative address of the completed chat.
      const receipt=continuation?.threadId?null:await this.continuationStore?.latestForWorkItem?.(key);
      const threadId=continuation?.threadId||receipt?.payload?.threadId;
      if(threadId)threads.push({threadId,role:work.role,workItemId:work.workItemId,state:work.state});
    }
    return {workItemId,address,threads,pendingQuestion:detail.run.pendingQuestion};
  });}
  async address(workItemId){
    const {item}=await this.runtime.openWorkItem(workItemId);
    if(!item.launchResult?.taskId)throw activityError("ADVISOR_WORK_NOT_LAUNCHED","Это дело ещё не передано во внедрение.");
    return {item,projectId:item.projectId,taskId:item.launchResult.taskId,runId:item.launchResult.runId};
  }
  async withSession(workItemId,action){
    const address=await this.address(workItemId),session=await this.projectCenter.openSession(address.projectId);
    try{return await action(address,session.projectCenterSessionId);}finally{this.projectCenter.closeSession(session.projectCenterSessionId);}
  }
  async read(workItemId){return this.withSession(workItemId,async(address,sessionId)=>{
    const detail=await this.projectCenter.detail(sessionId,address.taskId),run=detail.run;
    if(!run||run.runId!==address.runId)throw activityError("ADVISOR_RUN_NOT_FOUND","Связанный запуск больше не найден в Центре задач.");
    return {workItemId:address.item.id,projectId:address.projectId,taskId:address.taskId,title:detail.task.title,recordStatus:detail.task.recordStatus,run:{runId:run.runId,route:run.route,status:run.status,stage:run.stage,stateRevision:run.stateRevision,waitReason:run.waitReason,pauseRequested:run.pauseRequested,pendingQuestion:run.pendingQuestion,userAcceptance:run.userAcceptance,activeIncident:run.activeIncident,result:run.result,progress:run.progress,activity:run.activity},journalAvailable:true};
  });}
  async journal({workItemId,filter="all",density="key",cursor=null,limit=10}={}){return this.withSession(workItemId,async(address,sessionId)=>{
    const detail=await this.projectCenter.detail(sessionId,address.taskId);
    if(detail.run?.runId!==address.runId)throw activityError("ADVISOR_RUN_NOT_FOUND","Связанный запуск больше не найден в Центре задач.");
    const page=await this.projectCenter.journalPage(sessionId,address.taskId,{filter,density,cursor,limit:Math.max(1,Math.min(20,Number(limit)||10))});
    return {projectId:address.projectId,taskId:address.taskId,runId:address.runId,items:page.items.map(item=>({id:item.id,type:item.type,importance:item.importance,at:item.at,text:item.text,stage:item.stage,role:item.role,files:item.files})),cursor:page.cursor};
  });}
  async answer({workItemId,questionId,questionRevision,answer,optionId=null,approved=false}={}){if(typeof approved!=="boolean")throw activityError("ADVISOR_ANSWER_INVALID","Подтверждение ответа должно быть логическим значением.");return this.withSession(workItemId,async(address,sessionId)=>{
    const response=String(answer||"").trim();
    if(!response||response.length>6000)throw activityError("ADVISOR_ANSWER_INVALID","Нужен короткий ответ на вопрос внедрения.");
    const detail=await this.projectCenter.detail(sessionId,address.taskId),run=detail.run;
    if(!run||run.runId!==address.runId)throw activityError("ADVISOR_RUN_NOT_FOUND","Связанный запуск больше не найден в Центре задач.");
    const pending=run.pendingQuestion;
    if(!pending||pending.questionId!==questionId||pending.questionRevision!==questionRevision)throw activityError("ADVISOR_QUESTION_STALE","Этот вопрос уже не ожидает ответа. Перечитайте состояние дела.");
    if((address.item.acceptedLaunch||address.item.launchPassport)?.questionMode==="ask_user"&&approved!==true)throw activityError("ADVISOR_USER_ANSWER_REQUIRED","По этому делу ответ должен подтвердить пользователь.");
    const commandId=`advisor-answer-${digest(`${address.runId}\0${questionId}\0${questionRevision}\0${response}`).slice(0,32)}`;
    const result=await this.projectCenter.command(sessionId,{commandId,projectCenterSessionId:sessionId,projectId:address.projectId,projectTaskId:address.taskId,type:"ANSWER_QUESTION",expectedTaskRevision:detail.task.transferRevision,expectedRunRevision:run.stateRevision,payload:{runId:run.runId,questionId,questionRevision,answer:response,...(optionId?{optionId}:{})}});
    return {answered:true,workItemId:address.item.id,projectId:address.projectId,taskId:address.taskId,runId:run.runId,questionId,resultStatus:result?.state?.status||null};
  });}
}

module.exports={AdvisorActivityService};
