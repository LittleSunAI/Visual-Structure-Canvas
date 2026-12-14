"use strict";
const {fingerprint}=require('./contracts'),{ROLES,isReviewer}=require('./roles'),{messageIdFor}=require('./conversations');

// Presentation of an already verified native receipt, never a response parser
// for arbitrary chat history. Callers retain the original message and receipt.
function contentMessagePresentation(receipt,message){
  if(!receipt||!ROLES.includes(receipt.role)||receipt.role==='executor'||receipt.native?.nativeTerminalConfirmed!==true||receipt.native.status!=='completed')return null;
  const result=receipt.result,output=result?.structuredOutput;
  if(!output||typeof output!=='object'||Array.isArray(output)||typeof output.summary!=='string'||!output.summary.trim()||typeof result.response!=='string')return null;
  const reviewer=isReviewer(receipt.role),keys=reviewer?['verdict','summary','issues']:['outcome','summary'];
  if(Object.keys(output).length!==keys.length||keys.some(key=>!Object.hasOwn(output,key)))return null;
  if(reviewer?!['pass','revise'].includes(output.verdict)||!Array.isArray(output.issues)||output.issues.some(issue=>typeof issue!=='string'):!['complete','continue'].includes(output.outcome))return null;
  try{if(fingerprint(JSON.parse(result.response))!==fingerprint(output))return null;}catch{return null;}
  if(message?.projectId!==receipt.projectId||message.taskId!==receipt.taskId||message.channelRole!==receipt.role||message.speaker!=='assistant'||message.clientRequestId!==receipt.id||message.id!==messageIdFor(receipt.taskId,receipt.role,'assistant',receipt.id)||message.text!==result.response)return null;
  return {text:[output.summary,...(reviewer?output.issues.map(issue=>'• '+issue):[])].join('\n'),source:'saved-native-structured-output',messageId:message.id,invocationId:receipt.id,threadId:receipt.native.threadId,turnId:receipt.native.turnId,role:receipt.role,modelId:result.modelId??null,reasoningEffort:result.reasoningEffort??null,...(reviewer?{verdict:output.verdict,issues:output.issues}:{outcome:output.outcome})};
}
module.exports={contentMessagePresentation};
