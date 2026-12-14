"use strict";
const {sessionInstructions}=require("./instruction-parts");

const PREPARATION_SCHEMA = {
  type:"object", additionalProperties:false,
  properties:{outcome:{type:"string",enum:["complete","needs-user"]},message:{type:"string"},briefMarkdown:{type:["string","null"]},question:{type:["string","null"]}},
  required:["outcome","message","briefMarkdown","question"]
};

const REVIEW_SCHEMA = {
  type:"object", additionalProperties:false,
  properties:{message:{type:"string"},proposals:{type:"array",items:{type:"object",additionalProperties:false,properties:{groupKey:{type:"string"},disposition:{type:"string",enum:["fix","false-positive","deferred","excluded","accepted-risk","needs-decision"]},reason:{type:"string"}},required:["groupKey","disposition","reason"]}}},
  required:["message","proposals"]
};

const nativeTurn=(response,identity)=>response?.threadId&&response?.turnId?{...identity,threadId:response.threadId,turnId:response.turnId}:null;
class CheckAdvisorService {
  constructor({adapter = null} = {}) { this.adapter = adapter; }
  setAdapter(adapter) { this.adapter = adapter; }
  async runPreparation({session, projectRoot, message, operationId}) {
    if (!this.adapter?.runTurn) throw Object.assign(new Error("Check advisor is unavailable."), {code:"PROJECT_CHECK_ADVISOR_UNAVAILABLE"});
    const conversation = session.advisorConversation || {conversationId:null, messages:[]}, response = await this.adapter.runTurn({
      deliveryRole:"check-advisor-preparation", assignmentId:`advisor-preparation-r${session.checkBrief?.revision || 1}`, operationId:operationId || `advisor-preparation-message-${session.revision}`,
      threadId:conversation.phaseThreads?.preparation || conversation.conversationId, sessionId:session.sessionId, title:`Советчик проверки · ${session.title}`, projectRoot,
      instruction:String(message || "Продолжай"), checkBrief:session.checkBrief, outputSchema:PREPARATION_SCHEMA
    });
    if (!response?.threadId || !response.output || !PREPARATION_SCHEMA.properties.outcome.enum.includes(response.output.outcome)) throw Object.assign(new Error("Check advisor returned an invalid preparation result."), {code:"INVALID_PROJECT_CHECK_ADVISOR_RESULT"});
    return {response, conversation:{conversationId:conversation.conversationId || response.threadId,phaseThreads:{...(conversation.phaseThreads||{}),preparation:response.threadId}, messages:[...(conversation.messages || []), {role:"user",text:String(message || "Продолжай"),phase:"preparation"}, {role:"assistant",text:String(response.output.message || ""),phase:"preparation",outcome:response.output.outcome,nativeTurn:nativeTurn(response,{role:"check-advisor-preparation",assignmentId:`advisor-preparation-r${session.checkBrief?.revision || 1}`,operationId:operationId || `advisor-preparation-message-${session.revision}`})}], phase:"preparation"}};
  }
  async runReview({session, projectRoot, message, operationId}) {
    if (!this.adapter?.runTurn) throw Object.assign(new Error("Check advisor is unavailable."), {code:"PROJECT_CHECK_ADVISOR_UNAVAILABLE"});
    const part=sessionInstructions(session);
    const conversation = session.advisorConversation || {conversationId:null, messages:[]}, groups=(session.findingReview?.groups || []).map(group=>({...group,findings:(session.findings || []).filter(item=>group.findingIds.includes(item.findingId)).map(item=>({claim:item.claim,severity:item.severity,confidence:item.confidence,anchors:item.anchors}))})), response=await this.adapter.runTurn({
      deliveryRole:"check-advisor-findings-review", assignmentId:`advisor-review-r${session.findingReview?.revision || 1}`, operationId:operationId || `advisor-review-message-${session.revision}`,
      threadId:conversation.phaseThreads?.findingsReview || null, sessionId:session.sessionId, title:`Советчик проверки · ${session.title}`, projectRoot,
      instruction:`${part("advisorReviewUser")} ${String(message || "Продолжай")}\n\n${part("advisorReviewGroups")}\n${JSON.stringify(groups)}`, checkBrief:session.checkBrief, findingReview:session.findingReview, outputSchema:REVIEW_SCHEMA
    });
    if (!response?.threadId || !response.output || !Array.isArray(response.output.proposals)) throw Object.assign(new Error("Check advisor returned an invalid review result."), {code:"INVALID_PROJECT_CHECK_ADVISOR_RESULT"});
    return {response, conversation:{conversationId:conversation.conversationId || response.threadId,phaseThreads:{...(conversation.phaseThreads||{}),findingsReview:response.threadId}, messages:[...(conversation.messages || []), {role:"user",text:String(message || "Продолжай"),phase:"findings-review"}, {role:"assistant",text:String(response.output.message || ""),phase:"findings-review",nativeTurn:nativeTurn(response,{role:"check-advisor-findings-review",assignmentId:`advisor-review-r${session.findingReview?.revision || 1}`,operationId:operationId || `advisor-review-message-${session.revision}`})}], phase:"findings-review"}};
  }
}

module.exports = {CheckAdvisorService, PREPARATION_SCHEMA, REVIEW_SCHEMA};
