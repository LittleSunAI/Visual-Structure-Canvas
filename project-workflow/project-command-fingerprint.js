'use strict';
const {createHash}=require('node:crypto'),{invariant}=require('../multi-project/errors');
// Only these native local receipts have a session-independent command subject.
// Project/epoch/account authorization still runs on every request and replay.
function nativeTaskCommandFingerprint({channel,args,sessionProjectIdReadonly}){
 if(!['project-center:create-task-draft','project-center:add-chat-transfer'].includes(channel))return null;
 invariant(typeof sessionProjectIdReadonly==='function'&&Array.isArray(args)&&args.length===(channel==='project-center:create-task-draft'?2:3),'PROJECT_BINDING_REQUIRED','Native task command needs its project session.');
 const projectId=sessionProjectIdReadonly(args[0]);invariant(typeof projectId==='string'&&projectId,'PROJECT_BINDING_REQUIRED','Native project session is unavailable.');
 return createHash('sha256').update(JSON.stringify([channel,{nativeProjectId:projectId},...args.slice(1)])).digest('hex');
}
module.exports={nativeTaskCommandFingerprint};
