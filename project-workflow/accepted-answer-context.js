"use strict";

function acceptedAnswerContext({events=[],messages=[],answerRefs=[]}={}){
  const references=[];
  for(const event of events){
    if(event?.type==="QUESTION_ANSWERED"&&event.payloadRef)references.push({reference:event.payloadRef,questionId:event.payload?.questionId||null});
  }
  for(const reference of answerRefs)references.push({reference,questionId:null});
  if(!references.length)return "";
  const byId=new Map(messages.map(message=>[message.messageId,message])),seen=new Set(),answers=[];
  for(const entry of references){
    const messageId=String(entry.reference).split("/").at(-1);
    if(seen.has(messageId))continue;
    const message=byId.get(messageId);
    if(!message||message.role!=="user"||!message.metadata?.questionId||entry.questionId&&entry.questionId!==message.metadata.questionId){
      const error=new Error("The accepted user answer is unavailable or does not match its question.");
      error.code="PROJECT_ANSWER_MISSING";
      throw error;
    }
    seen.add(messageId);
    answers.push({questionId:message.metadata.questionId,questionRevision:message.metadata.questionRevision,optionId:message.metadata.optionId||null,answer:message.text});
  }
  return `UserAnswers.v1\nЭто уже принятые ответы пользователя на формальные вопросы текущего запуска. Примени их как решения во всех последующих рабочих ходах; не спрашивай то же самое снова лишь потому, что исходный документ ещё содержит просьбу уточнить это у пользователя. Если обнаружено новое явное противоречие, уточни именно его.\n${JSON.stringify(answers)}`;
}

module.exports={acceptedAnswerContext};
