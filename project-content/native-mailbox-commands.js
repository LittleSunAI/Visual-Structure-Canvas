'use strict';
const path=require('node:path');
const {invariant}=require('../multi-project/errors');
const {physicalPath}=require('../multi-project/model-source-permissions');
const {safeId,fingerprint,recordPath,clone,serialize}=require('./contracts');
const {ROLES}=require('./roles');
const {contextIdentity}=require('./metadata-access');
const DISCUSSION_PREFIX='Обсуждение в текущем чате. Ответь на вопрос; это сообщение не заменяет принятый комплект, требования текущего поручения или итог проверки. Предложенные изменения требуют отдельной редакции и принятия. Не редактируй служебные отчёты по этому сообщению.\n\n';

// Host-only command capture around the existing native mailbox. The command
// points at a thread/message before intake; neither a job nor a second history
// store is created. Delivery acknowledgement is not a model answer or verdict.
class ContentNativeMailboxCommands {
 constructor({mailbox,boundary,metadataAccess,conversations=boundary.adapter.conversations||null}){Object.assign(this,{mailbox,boundary,metadataAccess,conversations});this.store=boundary.adapter.service.store;}
 payload(request){
  const input=request.args[0],payload=input?.payload;
  invariant(input?.type==='discuss'&&payload&&typeof payload.text==='string'&&payload.text.trim(),'CONTENT_MESSAGE_INVALID','Native mailbox captures an existing discussion command.');
  const role=payload.role===undefined?'advisor':payload.role;
  invariant(ROLES.includes(role),'CONTENT_ROLE_INVALID','Native mailbox needs a captured role.');
  invariant(Object.keys(payload).every(key=>['text','role','attachments'].includes(key)),'CONTENT_MESSAGE_INVALID','A native message cannot replace accepted requirements or model settings.');
  const attachments=payload.attachments||[];invariant(Array.isArray(attachments)&&attachments.length<=100,'CONTENT_MESSAGE_INVALID','Discussion references must be bounded.');
  for(const ref of attachments){
   invariant(ref?.projectId===request.runtime.projectId&&ref.taskId===input.taskId&&typeof ref.title==='string'&&/^sha256:[a-f0-9]{64}$/u.test(ref.sourceVersion),'CONTENT_TARGET_MISMATCH','Discussion reference belongs to another project or task.');safeId(ref.materialId);
   invariant(['material','fragment'].includes(ref.scope?.kind)&&ref.scope.materialId===ref.materialId,'CONTENT_MESSAGE_INVALID','Discussion reference requires its material scope.');
   if(ref.scope.kind==='fragment')invariant(typeof ref.scope.quote==='string'&&ref.scope.sourceVersion===ref.sourceVersion&&ref.scope.locator?.kind==='utf16'&&Number.isSafeInteger(ref.scope.locator.start)&&Number.isSafeInteger(ref.scope.locator.end)&&ref.scope.locator.start>=0&&ref.scope.locator.end>ref.scope.locator.start&&ref.scope.locator.end-ref.scope.locator.start===ref.scope.quote.length,'CONTENT_MESSAGE_INVALID','Discussion fragment must retain its exact version and quote.');
  }
  // This insertion is scoped to this message/role, not a repeated COMMON
  // instruction. Existing worker requirements and review input stay immutable.
  const text=`${DISCUSSION_PREFIX}${payload.text}${attachments.length?`\n\nСохранённые ссылки обсуждения (не разрешение чтения текущего source):\n${serialize(attachments)}`:''}`;
  invariant(text.length<=32768,'CONTENT_MESSAGE_INVALID','Native discussion message exceeds its bounded size.');
  return {role,text};
 }
 async claims(address,messageId,{command=true}={}){
  const locations=await this.store.locations(address.projectId),snapshot=this.mailbox.chatService.registry.snapshotFilePath(address.projectRoot,address.threadId);
  invariant(path.isAbsolute(snapshot),'CONTENT_METADATA_SCOPE_REQUIRED','Mailbox paths must come from the native registry.');
  // The operation record is read through the exact native parent permit;
  // admitting it separately would deadlock against that parent's full hold.
  const records=[['tasks',address.taskId,'read'],['inputs',address.operationId,'read']];
  records.push(['commands',safeId(messageId),command?'write':'read']);
  if(command&&this.conversations&&address.role!=='executor')records.push(['channels',require('./conversations').channelIdFor(address.taskId,address.role),'write']);
  return [...records.map(([kind,id,mode])=>({resourceRoot:physicalPath(recordPath(locations.root,kind,id)),domain:'documents',namespace:'project-content-documents',mode,confidence:'exact'})),
   ...[path.join(`${snapshot}.mailbox`,`${safeId(messageId)}.json`),`${snapshot}.mailbox-index.json`].map(file=>({resourceRoot:physicalPath(file),domain:'documents',namespace:'project-conversation-documents',mode:'write',confidence:'exact'}))];
 }
 async execute(request){
  const requestContext=contextIdentity(request.runtime),input=request.args[0],projectId=request.runtime.projectId,messageId=safeId(request.envelope.commandId),{role,text}=this.payload(request);
  safeId(input.taskId);
  invariant(request.envelope.projectId===projectId&&input.commandId===messageId,'TARGET_MISMATCH','Native message differs from its project command.');
  const saved=await this.boundary.receipts.readCommand(projectId,messageId);
  // A durable command always wins over the currently visible operation. After
  // completion an old ACK can be read, but its message can never be retargeted.
  if(saved&&saved.nativeRef?.kind!=='content-native-mailbox')return null;
  const address=saved?.nativeRef||await this.mailbox.resolve(projectId,input.taskId,role);
  if(!address)return null;
  const ref=saved?.nativeRef||{...address,messageId,payloadHash:fingerprint(text)};
  invariant(ref.projectId===projectId&&ref.taskId===input.taskId&&ref.role===role&&ref.messageId===messageId&&ref.payloadHash===fingerprint(text),'TARGET_MISMATCH','Native message command changed its captured address or bytes.');
  invariant(physicalPath(request.runtime.sourceRoot)===physicalPath(ref.projectRoot),'STALE_PROJECT_CONTEXT','Native message command belongs to a different source root.');
  const context=await this.metadataAccess.captureContext(projectId),claims=await this.claims(ref,messageId);
  invariant(context.identity===requestContext,'STALE_PROJECT_CONTEXT','Project context changed during native message capture.');
  return this.metadataAccess.run(context,claims,async validate=>{
   const validateMetadata=async()=>{await validate();invariant(fingerprint(await this.claims(ref,messageId))===fingerprint(claims),'CONTENT_METADATA_SCOPE_REQUIRED','Native message file binding changed during IO.');};
   await validateMetadata();
   if(!saved){
    // Admission may wait behind FullComputer while the captured worker ends.
    // Before durable capture, absence goes back to the ordinary native route;
    // a different live worker is never substituted for the original address.
    const current=await this.mailbox.resolve(projectId,input.taskId,role);await validateMetadata();
    if(!current)return null;
    invariant(fingerprint(current)===fingerprint(address),'CONTENT_NATIVE_MAILBOX_CHANGED','Worker changed while native message capture waited for its metadata grant.');
   }
   return this.boundary.executeCommand({...request,invoke:async()=>{
    await validateMetadata();await this.mailbox.enqueue(ref,{messageId,text,validateMetadata});await validateMetadata();
    if(this.conversations&&role!=='executor')await this.conversations.linkNative(projectId,ref.taskId,{role,messageId},validateMetadata);
    return {commandId:messageId,taskId:ref.taskId,messageId,nativeRef:clone(ref),state:'queued',applied:false,modelCompleted:false};
   }},{nativeRef:ref});
  });
 }
 async deliver(ref,boundary=null){
  safeId(ref.messageId);const context=await this.metadataAccess.captureContext(ref.projectId),claims=await this.claims(ref,ref.messageId,{command:false});
  return this.metadataAccess.run(context,claims,async validate=>{
   const validateMetadata=async()=>{await validate();const live=await this.metadataAccess.contextForProject(ref.projectId);invariant(contextIdentity(live)===context.identity&&physicalPath(live.sourceRoot)===physicalPath(ref.projectRoot),'STALE_PROJECT_CONTEXT','Native acknowledgement belongs to an obsolete source binding.');invariant(fingerprint(await this.claims(ref,ref.messageId,{command:false}))===fingerprint(claims),'CONTENT_METADATA_SCOPE_REQUIRED','Native delivery file binding changed during IO.');await validate();};
   await validateMetadata();const saved=await this.boundary.receipts.readCommand(ref.projectId,ref.messageId);
   invariant(saved?.nativeRef&&fingerprint(saved.nativeRef)===fingerprint(ref),'CONTENT_NATIVE_MAILBOX_CHANGED','Delivery acknowledgement needs its exact durable command reference.');
   const confirmed=await this.mailbox.confirmed(ref,{messageId:ref.messageId,validateMetadata});
   if(confirmed)return confirmed;
   const reconciled=await this.mailbox.reconcile(ref,{messageId:ref.messageId,validateMetadata});
   if(reconciled)return reconciled;
   const {mode,expectedTurnId}=boundary||await this.mailbox.chatService.managedThreadMessageBoundary(this.mailbox.request(ref,ref.messageId,undefined,{dispatch:true,validateMetadata}));
   return this.mailbox.deliver(ref,{messageId:ref.messageId,mode,expectedTurnId,validateMetadata});
  });
 }
 async deliverAvailable(ref){
  return this.deliver(ref);
 }
 async inspect(ref){
  const projectId=safeId(ref.projectId),messageId=safeId(ref.messageId),context=await this.metadataAccess.captureContext(projectId);
  const viewClaims=async()=>{
   const locations=await this.store.locations(projectId),snapshot=this.mailbox.chatService.registry.snapshotFilePath(ref.projectRoot,ref.threadId);
   invariant(path.isAbsolute(snapshot),'CONTENT_METADATA_SCOPE_REQUIRED','Native message view needs its registry path.');
   return [[recordPath(locations.root,'commands',messageId),'project-content-documents'],[path.join(`${snapshot}.mailbox`,`${messageId}.json`),'project-conversation-documents']].map(([file,namespace])=>({resourceRoot:physicalPath(file),domain:'documents',namespace,mode:'read',confidence:'exact'}));
  };
  const claims=await viewClaims();
  return this.metadataAccess.run(context,claims,async validate=>{
   const validateMetadata=async()=>{await validate();const live=await this.metadataAccess.contextForProject(projectId);invariant(contextIdentity(live)===context.identity&&physicalPath(live.sourceRoot)===physicalPath(ref.projectRoot),'STALE_PROJECT_CONTEXT','Native message view belongs to an obsolete source binding.');invariant(fingerprint(await viewClaims())===fingerprint(claims),'CONTENT_METADATA_SCOPE_REQUIRED','Native message view path changed during IO.');await validate();};
   await validateMetadata();const saved=await this.boundary.receipts.readCommand(projectId,messageId);await validateMetadata();
   invariant(saved?.nativeRef&&fingerprint(saved.nativeRef)===fingerprint(ref),'CONTENT_NATIVE_MAILBOX_CHANGED','Native message view needs its exact durable command reference.');
   invariant(physicalPath(saved.sourceRoot)===physicalPath(ref.projectRoot),'STALE_PROJECT_CONTEXT','Native message view belongs to a different source root.');
   return this.mailbox.inspect(ref,{messageId,validateMetadata});
  });
 }
 async inspectCommand(projectId,{taskId,messageId,role}){
  safeId(projectId);safeId(taskId);safeId(messageId);invariant(ROLES.includes(role),'CONTENT_ROLE_INVALID','Native view needs its addressed role.');
  const context=await this.metadataAccess.captureContext(projectId),locations=await this.store.locations(projectId),file=physicalPath(recordPath(locations.root,'commands',messageId));
  const ref=await this.metadataAccess.run(context,[{resourceRoot:file,domain:'documents',namespace:'project-content-documents',mode:'read',confidence:'exact'}],async validate=>{
   await validate();invariant(physicalPath(recordPath((await this.store.locations(projectId)).root,'commands',messageId))===file,'CONTENT_METADATA_SCOPE_REQUIRED','Native command view storage binding changed.');
   const saved=await this.boundary.receipts.readCommand(projectId,messageId);await validate();
   invariant(saved?.nativeRef?.kind==='content-native-mailbox'&&saved.nativeRef.projectId===projectId&&saved.nativeRef.taskId===taskId&&saved.nativeRef.messageId===messageId&&saved.nativeRef.role===role,'CONTENT_NATIVE_MAILBOX_CHANGED','Native message belongs to another saved command, task or role.');return clone(saved.nativeRef);
  });
  invariant((await this.metadataAccess.captureContext(projectId)).identity===context.identity,'STALE_PROJECT_CONTEXT','Native message view changed project context between reads.');
  return this.inspect(ref);
 }
 async flush(projectId,taskId,role,{expectedThreadId=null}={}){
  const address=await this.mailbox.resolve(projectId,taskId,role);
  if(!address)return {state:'unavailable',delivered:0};
  invariant(!expectedThreadId||address.threadId===expectedThreadId,'CONTENT_NATIVE_MAILBOX_CHANGED','Worker boundary belongs to another captured native thread.');
  let delivered=0;
  // Bounded drain at an existing worker boundary, not a scheduler or timer.
  // Read order, release that read, then acquire the exact head's message IO.
  for(let count=0;count<100;count++){
   const snapshot=this.mailbox.chatService.registry.snapshotFilePath(address.projectRoot,address.threadId),context=await this.metadataAccess.captureContext(projectId);
   const order=await this.metadataAccess.run(context,[{resourceRoot:physicalPath(`${snapshot}.mailbox-index.json`),domain:'documents',namespace:'project-conversation-documents',mode:'read',confidence:'exact'}],validate=>this.mailbox.pending(address,{validateMetadata:async()=>{await validate();invariant(physicalPath(this.mailbox.chatService.registry.snapshotFilePath(address.projectRoot,address.threadId))===physicalPath(snapshot),'CONTENT_METADATA_SCOPE_REQUIRED','Pending-order path changed during native IO.');}}));
   if(!order.length)return {state:'empty',delivered};
   const messageId=safeId(order[0].messageId),locations=await this.store.locations(projectId);
   const saved=await this.metadataAccess.run(await this.metadataAccess.captureContext(projectId),[{resourceRoot:physicalPath(recordPath(locations.root,'commands',messageId)),domain:'documents',namespace:'project-content-documents',mode:'read',confidence:'exact'}],async validate=>{await validate();const value=await this.boundary.receipts.readCommand(projectId,messageId);await validate();return value;});
   const ref=saved?.nativeRef;
   invariant(ref?.kind==='content-native-mailbox'&&ref.messageId===messageId&&ref.projectId===projectId&&ref.taskId===taskId&&ref.role===role&&ref.operationId===address.operationId&&ref.inputHash===address.inputHash&&ref.threadId===address.threadId&&fingerprint(ref.owner)===fingerprint(address.owner),'CONTENT_NATIVE_MAILBOX_CHANGED','Pending head lost its immutable command and complete native address.');
   await this.deliverAvailable(ref);delivered++;
  }
  return {state:'partial',delivered};
 }
}
module.exports={ContentNativeMailboxCommands,DISCUSSION_PREFIX};
