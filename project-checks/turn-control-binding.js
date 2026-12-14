"use strict";
function checkTurnKey(projectId,sessionId){
 if(!projectId||!sessionId)throw Object.assign(new Error("Остановка проверки требует исходный проект и сессию."),{code:"TARGET_MISMATCH"});
 return JSON.stringify([String(projectId),String(sessionId)]);
}
// Keep the existing native turn index, but bind every control to its project.
// An interrupt ACK is a request to stop, not evidence that the writer stopped.
function createCheckTurnControl({admission,index,interruptTurn,readTurns=null,interruptRecordedTurn=null,stopProcesses=null}){
 return {stop:async(sessionId,{projectId,projectRoot}={})=>{
  const key=checkTurnKey(projectId,sessionId),threads=[...(index.get(key)||[])];
  // Stop a source/turn admission that is still waiting as well as live turns.
  for(const ownerType of ["project-check","project-check-turn"])await admission.interruptOwner(String(projectId),ownerType,String(sessionId),{outcome:"paused",reasonCode:"NATIVE_CHECK_CONTROL"});
  const saved=readTurns?await readTurns(projectRoot,sessionId):[],records=new Map();
  for(const record of saved)if(["starting","running","unconfirmed"].includes(record.state)&&record.threadId&&record.turnId)records.set(JSON.stringify([record.threadId,record.turnId]),record);
  const recordedThreads=new Set(interruptRecordedTurn?[...records.values()].map(record=>record.threadId):[]),operations=threads.filter(threadId=>!recordedThreads.has(threadId)).map(threadId=>()=>interruptTurn(threadId));
  if(interruptRecordedTurn)for(const record of records.values())operations.push(()=>interruptRecordedTurn(record.threadId,record.turnId));
  if(stopProcesses)operations.push(()=>stopProcesses(projectId,sessionId));
  const results=await Promise.allSettled(operations.map(operation=>Promise.resolve().then(operation)));
  return {requested:operations.length,failed:results.filter(result=>result.status==="rejected").length,missingAcknowledgement:saved.filter(record=>["starting","running","unconfirmed"].includes(record.state)&&!record.turnId).length};
 }};
}
module.exports={checkTurnKey,createCheckTurnControl};
