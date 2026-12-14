"use strict";
// The pending question has no role field. Its single native USER waiter is
// authoritative, just as it is for ANSWER_QUESTION in the lifecycle reducer.
function nativeQuestionRole(run) {
 const waiting=Object.values(run.workItems||{}).filter(item=>item.state==='WAITING'&&item.waitReason==='USER');
 const role=waiting.length===1?waiting[0].role:null;
 return require('../project-workflow/authoritative-records').ROLE_NAMES.includes(role)?role:null;
}
// Reuse native question commands and their durable conversation/event evidence.
// An ACK lost after application must not ask a dependent UI model or answer twice.
async function answerNativeQuestion({store,conversation,center,wake,projectId,receipt,question,answer}){
 const task=await store.readTask(projectId,receipt.taskId),run=await store.readRunState(projectId,receipt.runId);
 if(!task||!run||run.taskId!==task.taskId||task.selectedRunId!==run.runId||question.runId!==run.runId||run.executionParent&&run.executionParent.handoffId!==receipt.handoffId)throw Error("Запуск вопроса больше не активен.");
 const commandId=`ui-answer-${question.questionId}-${question.revision}`,text=String(answer).trim(),events=await store.readRunEvents(projectId,run.runId),messages=await conversation.list(projectId,task.taskId);
 const acceptedAnswer=(events,messages)=>messages.find(message=>message.role==="user"&&message.metadata?.questionId===question.questionId&&message.metadata.questionRevision===question.revision&&events.some(event=>event.type==="QUESTION_ANSWERED"&&event.payload?.questionId===question.questionId&&event.payloadRef===`project-conversation/${task.taskId}/${message.messageId}`));
 const accepted=acceptedAnswer(events,messages);
 if(accepted){if(accepted.text!==text)throw Error("Принятый ответ на этот вопрос отличается.");return {accepted:true,replayed:true};}
 if(!run.pendingQuestion||run.pendingQuestion.questionId!==question.questionId||run.pendingQuestion.revision!==question.revision)throw Error("Вопрос штатного запуска уже изменился.");
 const prior=messages.find(message=>message.metadata?.answerCommandId===commandId);
 if(prior&&(prior.role!=="user"||prior.text!==text||prior.metadata.questionId!==question.questionId||prior.metadata.questionRevision!==question.revision))throw Error("Повтор ответа не совпадает с сохранённой командой.");
 const session=await center.openSession(projectId);
 try{await center.command(session.projectCenterSessionId,{type:"ANSWER_QUESTION",commandId,projectCenterSessionId:session.projectCenterSessionId,projectId,projectTaskId:task.taskId,expectedTaskRevision:task.transferRevision,expectedRunRevision:run.stateRevision,payload:{runId:run.runId,questionId:question.questionId,questionRevision:question.revision,answer:text}});}
 catch(error){
  // Two equal state transitions may have different event IDs. Reconciliation
  // is settled only by the store's validated durable answer event, never by
  // ignoring a persistence error or writing a replacement marker.
  if(!['PROJECT_CENTER_REVISION_CONFLICT','PROJECT_STORE_REVISION_CONFLICT','RECONCILE_REQUIRED'].includes(error.code))throw error;
  const current=await store.readTask(projectId,receipt.taskId),latest=await store.readRunState(projectId,receipt.runId);
  if(current?.selectedRunId!==run.runId||latest?.taskId!==task.taskId||latest.executionParent&&latest.executionParent.handoffId!==receipt.handoffId)throw error;
  const replay=acceptedAnswer(await store.readRunEvents(projectId,run.runId),await conversation.list(projectId,task.taskId));
  if(!replay||replay.text!==text)throw error;
  return {accepted:true,replayed:true};
 }
 finally{center.closeSession(session.projectCenterSessionId);}
 await wake(projectId);return {accepted:true,replayed:false};
}
module.exports={answerNativeQuestion,nativeQuestionRole};
