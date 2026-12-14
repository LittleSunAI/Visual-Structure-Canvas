"use strict";
const {invariant} = require("../multi-project/errors");
const {ROLES} = require("./roles");
const {safeId,clone,fingerprint,recordData,recordPath} = require("./contracts");
const {physicalPath}=require("../multi-project/model-source-permissions");
const localRole = role => {
  invariant(ROLES.includes(role),"CONTENT_ROLE_INVALID","Unknown content channel.");
  invariant(role !== "executor","CONTENT_EXECUTOR_NATIVE_CHANNEL","Executor history and mailbox belong to the linked native Workflow.");
  return role;
};
const channelIdFor = (taskId,role) => `cc-${fingerprint({taskId:safeId(taskId),role:localRole(role)}).slice(7)}`;
const messageIdFor = (taskId,role,speaker,clientRequestId) => `cm-${fingerprint({taskId:safeId(taskId),role:localRole(role),speaker,clientRequestId:safeId(clientRequestId)}).slice(7)}`;
class ContentConversations {
  constructor({store,metadataAccess=null}) {this.store=store;this.metadataAccess=metadataAccess;this.nativeMessageReader=null;}
  async readReadonly(projectId,taskId,{role,cursor=null,limit=30,signal,nativeMessageReader=null}={}){
    safeId(projectId);safeId(taskId);localRole(role);
    const {savedRevision,savedPage}=require('../multi-project/control-center-read-utils'),task=await this.store.readReadonly(projectId,'tasks',taskId,{signal});
    invariant(task,'CONTENT_TASK_NOT_FOUND','Native channel needs its owning task.');
    const id=channelIdFor(taskId,role),channel=await this.store.readReadonly(projectId,'channels',id,{signal});
    if(!channel)return {taskId,role,messages:[],cursor:null,coverage:{complete:false,code:'CONTENT_CHANNEL_NOT_RECORDED'}};
    invariant(channel.taskId===taskId&&channel.role===role,'CONTENT_TARGET_MISMATCH','Native channel head belongs to another owner.');
    const revision=savedRevision(channel),page=savedPage(channel.messageIds,{section:'chats',channel:role,cursor,limit},revision),messages=[],issues=[];
    for(const messageId of page.items){
      signal?.throwIfAborted();if(messageId.startsWith('native:')){
        if(!nativeMessageReader){messages.push({id:messageId,nativeMessageId:messageId.slice(7),text:null,unavailable:true});issues.push({code:'CONTENT_NATIVE_MAILBOX_TEXT_NOT_CONNECTED'});continue;}
        const view=await nativeMessageReader({taskId,role,messageId:messageId.slice(7),signal}),prefix=require('./native-mailbox-commands').DISCUSSION_PREFIX;
        messages.push({id:messageId,taskId,channelRole:role,speaker:'user',text:typeof view.text==='string'&&view.text.startsWith(prefix)?view.text.slice(prefix.length):view.text,nativeMailbox:true,state:view.state,nativeReceived:view.nativeReceived,modelCompleted:false,historyPending:view.historyPending,sourceRevision:view.sourceRevision});
        if(view.historyPending)issues.push({code:'CONTENT_NATIVE_MAILBOX_TEXT_PRUNED'});continue;
      }
      const message=await this.store.readReadonly(projectId,'chat-messages',messageId,{signal});invariant(message?.taskId===taskId&&message.channelRole===role,'CONTENT_MESSAGE_MISSING','Native saved message belongs to another channel.');messages.push(message);
    }
    const presented=await require('./origin-message-presentation').readOriginMessagePresentations({store:this.store,projectId,taskId,role,channel,messages,signal});
    invariant(revision===savedRevision(await this.store.readReadonly(projectId,'channels',id,{signal})),'CENTER_READ_CHANGED','Native channel changed during read.');
    invariant(savedRevision(task)===savedRevision(await this.store.readReadonly(projectId,'tasks',taskId,{signal})),'CENTER_READ_CHANGED','Native channel task changed during read.');
    return {taskId,role,threadId:channel.threadId??null,channelRevision:channel.revision,messages:presented,cursor:page.cursor,total:page.total,sourceRevision:revision,coverage:{complete:!issues.length,issues}};
  }
  async linkNative(projectId,taskId,{role,messageId},validate){
    safeId(projectId);safeId(taskId);localRole(role);safeId(messageId);invariant(typeof validate==='function','CONTENT_METADATA_SCOPE_REQUIRED','Native channel link needs its admitted host guard.');
    return this.store.withProject(projectId,async records=>{
      await validate();const saved=await records.read('commands',messageId),ref=saved?.receipt?.nativeRef;
      invariant(ref?.kind==='content-native-mailbox'&&ref.projectId===projectId&&ref.taskId===taskId&&ref.role===role&&ref.messageId===messageId,'CONTENT_NATIVE_MAILBOX_CHANGED','Channel link needs its exact durable native command.');
      const id=channelIdFor(taskId,role),prior=await records.read('channels',id),key=`native:${messageId}`;
      invariant(prior?.taskId===taskId&&prior.role===role,'CONTENT_CHANNEL_UNAVAILABLE','Native message needs its existing role channel.');
      if(prior.messageIds.includes(key))return prior;
      await validate();return records.save('channels',id,{...recordData(prior),messageIds:[...prior.messageIds,key]},prior.revision);
    });
  }
  // Trusted provider callback only. Renderer messages cannot select a remote
  // thread or claim that an instruction was applied.
  async bindThread(projectId,taskId,{role,threadId,appliedInstructionHash,expectedInstructionHash=null,workspaceOperationId=null,workspaceInvocationId=null,workspaceReceiptRef=null,applicationHandoff=null,unstartedHandoff=null,signal=null}) {
    safeId(projectId);safeId(taskId);localRole(role);safeId(threadId);
    invariant(appliedInstructionHash===undefined || /^sha256:[a-f0-9]{64}$/u.test(appliedInstructionHash),"CONTENT_INSTRUCTION_DELIVERY_INVALID","Instruction delivery needs its actual native hash.");
    const id=channelIdFor(taskId,role),write=validate=>this.store.withProject(projectId,async records=>{
      if(validate)await validate();
      invariant(await records.read("tasks",taskId),"CONTENT_TASK_NOT_FOUND","Native channel needs its owning task.");
      const prior=await records.read("channels",id);
      if(prior?.threadId&&prior.threadId!==threadId){
        const proof=unstartedHandoff||applicationHandoff;
        invariant(proof&&Object.keys(proof).length===3&&!(unstartedHandoff&&applicationHandoff),'CONTENT_CHANNEL_THREAD_CHANGED','A task/role cannot silently replace its native thread.');
        const validate=unstartedHandoff?require('./unstarted-channel-handoff').validateUnstartedChannelHandoff:require('./application-channel-handoff').validateApplicationChannelHandoff;
        await validate({store:this.store,records,projectId,taskId,role,threadId,prior,proof,metadataAccess:this.metadataAccess});
      }
      const value=prior?recordData(prior):{taskId,role,threadId:null,messageIds:[]};
      if(prior?.threadId!==threadId&&applicationHandoff){delete value.workspaceOperationId;delete value.workspaceInvocationId;delete value.workspaceReceiptRef;}
      if(prior?.threadId!==threadId&&unstartedHandoff){delete value.workspaceInvocationId;delete value.workspaceReceiptRef;}
      if(appliedInstructionHash!==undefined && value.appliedInstructionHash!==appliedInstructionHash) {
        invariant((value.appliedInstructionHash||null)===expectedInstructionHash,"CONTENT_CHANNEL_STALE_DELIVERY","Late instruction delivery cannot replace a newer channel checkpoint.");
        value.appliedInstructionHash=appliedInstructionHash;
      }
      if(workspaceOperationId!==null){safeId(workspaceOperationId);invariant(!value.workspaceOperationId || value.workspaceOperationId===workspaceOperationId,"CONTENT_CHANNEL_WORKSPACE_CHANGED","Native channel workspace cannot silently move between operations.");value.workspaceOperationId=workspaceOperationId;}
      if(workspaceInvocationId!==null){safeId(workspaceInvocationId);invariant(value.workspaceOperationId && (!value.workspaceInvocationId || value.workspaceInvocationId===workspaceInvocationId),"CONTENT_CHANNEL_WORKSPACE_CHANGED","Native workspace origin cannot silently change invocation.");value.workspaceInvocationId=workspaceInvocationId;}
      if(workspaceReceiptRef!==null){invariant(value.workspaceInvocationId && workspaceReceiptRef.fileId===`turn-${value.workspaceInvocationId}` && /^sha256:[a-f0-9]{64}$/u.test(workspaceReceiptRef.hash) && (!value.workspaceReceiptRef || fingerprint(value.workspaceReceiptRef)===fingerprint(workspaceReceiptRef)),"CONTENT_CHANNEL_WORKSPACE_CHANGED","Native workspace origin needs its exact immutable receipt.");value.workspaceReceiptRef=clone(workspaceReceiptRef);}
      value.threadId=threadId;
      if(prior && fingerprint(recordData(prior))===fingerprint(value))return prior;
      return records.save("channels",id,value,prior?.revision||0);
    });
    if(!this.metadataAccess)return write();
    const context=await this.metadataAccess.captureContext(projectId),locations=await this.store.locations(projectId);
    const claims=[["tasks",taskId,"read"],["channels",id,"write"]].map(([kind,key,mode])=>({resourceRoot:physicalPath(recordPath(locations.root,kind,key)),domain:"documents",namespace:"project-content-documents",mode,confidence:"exact"}));
    // Operation/receipt reads are already covered by the callback's native
    // inherited grant. Reacquiring them as unrelated metadata would conflict
    // with the held reviewer and deadlock its own onThreadSelected callback.
    return this.metadataAccess.run(context,claims,write,null,{signal});
  }
  async capturedReadonly(projectId,taskId,{role,speaker,text,attachments=[],clientRequestId}){
    safeId(projectId);const id=messageIdFor(taskId,role,speaker,clientRequestId),headId=channelIdFor(taskId,role),message=await this.store.readReadonly(projectId,'chat-messages',id),head=await this.store.readReadonly(projectId,'channels',headId);
    invariant(!message||fingerprint(recordData(message))===fingerprint({taskId,channelRole:role,speaker,text,attachments,clientRequestId}),'CONTENT_MESSAGE_REUSED','Captured message identity changed.');
    invariant(!head||head.taskId===taskId&&head.role===role,'CONTENT_TARGET_MISMATCH','Captured channel belongs to another owner.');
    return Boolean(message&&head?.messageIds.includes(id));
  }
  async append(projectId,taskId,{role,speaker,text,attachments=[],clientRequestId},captureGrant=null,{waitForAdmission=true}={}) {
    safeId(projectId);safeId(taskId);localRole(role);safeId(clientRequestId);
    invariant(["user","assistant","system"].includes(speaker) && typeof text === "string" && text.trim(),"CONTENT_MESSAGE_INVALID","A conversation message needs its speaker and text.");
    invariant(Array.isArray(attachments),"CONTENT_MESSAGE_INVALID","Attachments must be typed references.");
    for(const ref of attachments){
      invariant(ref?.projectId === projectId && ref.taskId === taskId && typeof ref.title === "string" && /^sha256:[a-f0-9]{64}$/u.test(ref.sourceVersion),"CONTENT_TARGET_MISMATCH","Conversation attachment belongs to another project or task.");safeId(ref.materialId);
      invariant(["material","fragment"].includes(ref.scope?.kind) && ref.scope.materialId === ref.materialId,"CONTENT_MESSAGE_INVALID","Attachment is missing its material scope.");
      if(ref.scope.kind === "fragment") invariant(typeof ref.scope.quote === "string" && ref.scope.sourceVersion === ref.sourceVersion && ref.scope.locator?.kind === "utf16" && Number.isSafeInteger(ref.scope.locator.start) && Number.isSafeInteger(ref.scope.locator.end) && ref.scope.locator.start>=0 && ref.scope.locator.end>ref.scope.locator.start && ref.scope.locator.end-ref.scope.locator.start === ref.scope.quote.length,"CONTENT_MESSAGE_INVALID","Fragment reference is incomplete.");
    }
    const id=messageIdFor(taskId,role,speaker,clientRequestId),channelId=channelIdFor(taskId,role),value={taskId,channelRole:role,speaker,text,attachments:clone(attachments),clientRequestId};
    const write=validate=>this.store.withProject(projectId,async records=>{
      if(validate)await validate();
      invariant(await records.read("tasks",taskId),"CONTENT_TASK_NOT_FOUND","Conversation needs its owning task.");
      const previous=await records.read("chat-messages",id);
      invariant(!previous || fingerprint(recordData(previous)) === fingerprint(value),"CONTENT_MESSAGE_REUSED","Message ID was reused with different content or attachments.");
      const channel=await records.read("channels",channelId);
      invariant(!channel || channel.taskId === taskId && channel.role === role,"CONTENT_TARGET_MISMATCH","Conversation head belongs to another channel.");
      // Message before link: interruption repairs the same reference, never a
      // second message. This is a mailbox/history, not an execution scheduler.
      const message=previous || await records.putImmutable("chat-messages",id,value);
      if(!channel?.messageIds.includes(id)) await records.save("channels",channelId,{...(channel?recordData(channel):{taskId,role,threadId:null}),messageIds:[...(channel?.messageIds||[]),id]},channel?.revision||0);
      return message;
    });
    if(!this.metadataAccess)return write(); // Trusted standalone store callers.
    const context=captureGrant?.context || await this.metadataAccess.captureContext(projectId),locations=await this.store.locations(projectId);
    invariant(context.projectId===projectId,"TARGET_MISMATCH","Borrowed conversation capture belongs to another project.");
    const claims=[["tasks",taskId,"read"],["channels",channelId,"write"],["chat-messages",id,"write"]].map(([kind,key,mode])=>({resourceRoot:physicalPath(recordPath(locations.root,kind,key)),domain:"documents",namespace:"project-content-documents",mode,confidence:"exact"}));
    return this.metadataAccess.run(context,claims,write,captureGrant?.lease || null,{waitForAdmission});
  }
  async describe(projectId,taskId,{role}={}) {
    safeId(projectId);safeId(taskId);localRole(role);
    return this.store.withProject(projectId,async records=>{
      invariant(await records.read('tasks',taskId),'CONTENT_TASK_NOT_FOUND','Conversation needs its owning task.');
      const channel=await records.read('channels',channelIdFor(taskId,role));
      invariant(!channel||channel.taskId===taskId&&channel.role===role,'CONTENT_TARGET_MISMATCH','Conversation head belongs to another channel.');
      return {taskId,role,channelRevision:channel?.revision||0,threadId:channel?.threadId||null,total:channel?.messageIds.length||0};
    });
  }
  async read(projectId,taskId,{role,beforeId=null,limit=100}={}) {
    safeId(projectId);safeId(taskId);localRole(role);
    invariant(Number.isSafeInteger(limit) && limit>=1 && limit<=250,"CONTENT_INVALID_CURSOR","Conversation page size is invalid.");
    if(beforeId!==null)safeId(typeof beforeId==='string'&&beforeId.startsWith('native:')?beforeId.slice(7):beforeId);
    let capturedChannel=null;
    const page=await this.store.withProject(projectId,async records=>{
      invariant(await records.read("tasks",taskId),"CONTENT_TASK_NOT_FOUND","Conversation needs its owning task.");
      const channel=await records.read("channels",channelIdFor(taskId,role));
      invariant(!channel || channel.taskId === taskId && channel.role === role,"CONTENT_TARGET_MISMATCH","Conversation head belongs to another channel.");
      const ids=channel?.messageIds||[],end=beforeId===null?ids.length:ids.indexOf(beforeId);
      capturedChannel=channel?fingerprint(recordData(channel)):null;
      invariant(end>=0,"CONTENT_INVALID_CURSOR","Conversation cursor belongs to another history.");
      const start=Math.max(0,end-limit),messages=[];
      for(const id of ids.slice(start,end)){
        if(id.startsWith('native:')){messages.push({id,nativeMessageId:id.slice(7)});continue;}
        const message=await records.read("chat-messages",id);
        invariant(message && message.taskId===taskId && message.channelRole===role,"CONTENT_MESSAGE_MISSING","Conversation message is missing or has another owner.");messages.push(message);
      }
      return {taskId,role,nativeOrigin:channel?{threadId:channel.threadId,workspaceOperationId:channel.workspaceOperationId,workspaceInvocationId:channel.workspaceInvocationId,workspaceReceiptRef:channel.workspaceReceiptRef}:null,channelRevision:channel?.revision||0,threadId:channel?.threadId||null,appliedInstructionHash:channel?.appliedInstructionHash||null,messages,beforeId:start>0?ids[start]:null,total:ids.length};
    });
    // Release the store mutex before native metadata admission/RPC. A writer
    // may already own the command grant while waiting to append its head link.
    for(let index=0;index<page.messages.length;index++){
      const message=page.messages[index];if(!message.nativeMessageId)continue;
      invariant(this.nativeMessageReader,'CONTENT_CHANNEL_UNAVAILABLE','Native message history is not connected.');
      const view=await this.nativeMessageReader(projectId,{taskId,role,messageId:message.nativeMessageId});
      const prefix=require('./native-mailbox-commands').DISCUSSION_PREFIX;
      page.messages[index]={id:message.id,taskId,channelRole:role,speaker:'user',text:view.text.startsWith(prefix)?view.text.slice(prefix.length):view.text,nativeMailbox:true,state:view.state,nativeReceived:view.nativeReceived,modelCompleted:false,...(view.historyPending?{historyPending:true}:{})};
    }
    page.messages=await require('./origin-message-presentation').readOriginMessagePresentations({store:this.store,projectId,taskId,role,channel:page.nativeOrigin,messages:page.messages});
    // Native admission runs outside the mutex. Later appends are harmless to
    // this captured page, but replacing its origin or any captured link is not.
    const latest=await this.store.readReadonly(projectId,'channels',channelIdFor(taskId,role));
    invariant(capturedChannel===null?!latest:Boolean(latest&&latest.revision>=page.channelRevision&&latest.messageIds.length>=page.total&&fingerprint({...recordData(latest),messageIds:latest.messageIds.slice(0,page.total)})===capturedChannel),'CONTENT_CHANNEL_CHANGED','Native conversation origin or captured history changed during presentation read.');
    return page;
  }
}
module.exports={ContentConversations,channelIdFor,messageIdFor};
