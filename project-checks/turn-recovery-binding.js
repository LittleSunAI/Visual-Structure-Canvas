"use strict";

function unknownCheckTurn(saved,reason){
 return Object.assign(new Error("Исход прежнего хода проверки ещё не подтверждён. Новый запрос не отправлен."),{
  code:"PROJECT_CHECK_TURN_UNCONFIRMED",nativeEffectUnknown:true,nativeThreadId:saved?.threadId||null,nativeTurnId:saved?.turnId||null,reason
 });
}

// Keep the native tool error contract while sharing exact-turn recovery.
function reconcileCheckTurn(options){return require("../multi-project/native-turn-recovery").reconcileNativeTurn({...options,unknown:unknownCheckTurn});}

function checkDispatchKey(sessionId,identity,attempt){
 if(!Number.isInteger(attempt)||attempt<1)throw new TypeError("Check turn requires a positive dispatch attempt.");
 return `check-turn:${JSON.stringify([String(sessionId),String(identity.role),String(identity.assignmentId),String(identity.operationId),attempt])}`;
}
function findAdmittedCheckDispatch(requests,{projectId,sessionId,commandId}){
 const matches=requests.filter(request=>request.projectId===String(projectId)&&request.ownerType==="project-check-turn"&&request.ownerId===String(sessionId)&&request.idempotencyKey===commandId);
 if(matches.length!==1)return null;
 const candidates=[matches[0].nativeDispatch,matches[0].nativeEffect].filter(value=>value?.threadId&&value?.turnId),dispatch=candidates[0];
 if(!dispatch||candidates.some(value=>value.threadId!==dispatch.threadId||value.turnId!==dispatch.turnId))return null;
 return {threadId:dispatch.threadId,turnId:dispatch.turnId};
}
module.exports={reconcileCheckTurn,unknownCheckTurn,checkDispatchKey,findAdmittedCheckDispatch};
