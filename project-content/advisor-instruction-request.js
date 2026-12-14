"use strict";
const {invariant}=require('../multi-project/errors'),{safeId,fingerprint,clone}=require('./contracts');
const plain=value=>value&&typeof value==='object'&&!Array.isArray(value);
const keys=(value,allowed)=>plain(value)&&Object.keys(value).every(key=>allowed.includes(key));

// Foundation only: build one addressed native draft command from the frozen
// advisor context. It does not grant access, write, enqueue, accept or apply.
function advisorInstructionRequest({input,turn,call,args}){
 invariant(input?.request?.type==='discuss'&&require('./discussion-role').discussionRole(input.request.payload)==='advisor'&&input.roleAssignments?.advisor,'CONTENT_ADVISOR_CONTEXT_REQUIRED','Draft wishes belong to the captured advisor conversation.');
 const projectId=safeId(input.projectId),taskId=safeId(input.taskSnapshot?.id),operationId=safeId(input.request.binding?.operationId);
 invariant(input.request.projectId===projectId&&input.request.taskId===taskId&&input.request.binding.projectId===projectId&&turn?.role==='advisor'&&turn.id&&turn.startRequested&&turn.threadId&&turn.turnId&&!turn.receiptRef&&call?.threadId===turn.threadId&&call.turnId===turn.turnId&&call.tool==='content_save_instruction'&&typeof call.callId==='string'&&call.callId.length>0&&call.callId.length<=512,'CONTENT_TURN_TARGET_MISMATCH','Only the exact acknowledged advisor tool call may propose a draft command.');
 invariant(keys(args,['instructionId','mode','text','scope'])&&['instruction','literal'].includes(args.mode??'instruction')&&typeof args.text==='string'&&((args.mode??'instruction')==='literal'||args.text.trim().length>0)&&Buffer.byteLength(args.text)<=128*1024,'CONTENT_ADVISOR_TOOL_INVALID','Supply a wish or literal replacement and its visible scope.');
 const scope=args.scope,task=input.taskSnapshot,instructions=input.instructions||[],attachments=input.request.payload.attachments||[];
 invariant(plain(scope),'CONTENT_ADVISOR_SCOPE_INVALID','Choose a visible material, fragment, group or explicit new material.');
 for(const attachment of attachments)invariant(attachment?.projectId===projectId&&attachment.taskId===taskId&&attachment.scope?.materialId===attachment.materialId&&/^sha256:[a-f0-9]{64}$/u.test(attachment.sourceVersion||'')&&(attachment.scope.kind!=='fragment'||attachment.scope.sourceVersion===attachment.sourceVersion),'CONTENT_TARGET_MISMATCH','Attached scope belongs to another project, task or source version.');
 if(scope.kind==='new'){
  invariant(keys(scope,['kind','type','title'])&&(scope.type===undefined||['text','image','audio','video'].includes(scope.type))&&(scope.title===undefined||typeof scope.title==='string'&&scope.title.length<=1000),'CONTENT_ADVISOR_SCOPE_INVALID','A new wish has a title/type; native application resolves its destination later.');
 }else if(scope.kind==='group'){
  safeId(scope.groupId);invariant(keys(scope,['kind','groupId'])&&task.groups?.some(group=>group.id===scope.groupId),'CONTENT_ADVISOR_SCOPE_INVALID','Group must belong to the captured task.');
 }else if(scope.kind==='material'){
  safeId(scope.materialId);const visible=new Set([...(task.selectedMaterialIds||[]),...(task.groups||[]).flatMap(group=>group.materialIds||[]),...instructions.filter(item=>['material','fragment'].includes(item.scope?.kind)).map(item=>item.scope.materialId),...attachments.map(item=>item.materialId)]);
  invariant(keys(scope,['kind','materialId'])&&visible.has(scope.materialId),'CONTENT_ADVISOR_SCOPE_INVALID','Material must already be selected or attached in this task.');
 }else if(scope.kind==='fragment'){
  safeId(scope.materialId);const locator=scope.locator;
  invariant(keys(scope,['kind','materialId','sourceVersion','quote','locator'])&&/^sha256:[a-f0-9]{64}$/u.test(scope.sourceVersion||'')&&typeof scope.quote==='string'&&keys(locator,['kind','start','end'])&&locator.kind==='utf16'&&Number.isSafeInteger(locator.start)&&Number.isSafeInteger(locator.end)&&locator.start>=0&&locator.end>locator.start&&scope.quote.length===locator.end-locator.start,'CONTENT_ADVISOR_SCOPE_INVALID','Fragment requires its exact captured quote and UTF-16 address.');
  invariant([...instructions.map(item=>item.scope),...attachments.map(item=>item.scope)].some(captured=>captured?.kind==='fragment'&&fingerprint(captured)===fingerprint(scope)),'CONTENT_ADVISOR_SCOPE_INVALID','The model cannot invent or move a fragment address.');
 }else invariant(false,'CONTENT_ADVISOR_SCOPE_INVALID','Unsupported draft scope.');
 const previous=args.instructionId===undefined?null:instructions.find(item=>item.id===safeId(args.instructionId));
 invariant(args.instructionId===undefined||previous?.taskId===taskId&&Number.isSafeInteger(previous.revision)&&previous.revision>0&&fingerprint(previous.scope)===fingerprint(scope),'CONTENT_ADVISOR_INSTRUCTION_INVALID','Only a captured instruction at its exact revision/scope may be updated.');
 const identity=fingerprint({projectId,taskId,operationId,invocationId:turn.id,threadId:turn.threadId,turnId:turn.turnId,callId:call.callId}).slice(7,47);
 return {type:'instruction',taskId,commandId:'advisor-wish-'+identity,instructionId:previous?.id||'ci-'+identity,expectedRevision:previous?.revision||0,mode:args.mode??'instruction',text:args.text,scope:clone(scope)};
}
module.exports={advisorInstructionRequest};
