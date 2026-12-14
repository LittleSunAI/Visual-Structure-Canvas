"use strict";
function conversationOwner(projectId,role,previous=null){
  const sessionId=`project-autotests:${projectId}`;
  if(previous&&(previous.kind!=="project-autotests"||previous.role!==role||previous.sessionId!==sessionId))throw Object.assign(new Error("Прежний чат принадлежит другому проекту или роли."),{code:"CONVERSATION_OWNER_MISMATCH"});
  // Older chats used the first operation's id. Keep their actual registered
  // owner rather than reassigning the thread or creating a replacement chat.
  return {ownerId:previous?.ownerId||`${sessionId}:${role}`,sessionId};
}
module.exports={conversationOwner};
