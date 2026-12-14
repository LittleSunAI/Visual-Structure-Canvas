'use strict';
const {invariant}=require('../multi-project/errors'),{savedRevision,savedPage}=require('../multi-project/control-center-read-utils');
const {aggregateNativeTurnUsage}=require('../multi-project/control-center-usage');
const outboxTextPrefix='native-outbox-text:v1:';
function outboxTextReference(context,owner,item,sourceRevision,basisRevision){
 if(!Number.isSafeInteger(basisRevision)||basisRevision<0)return null;
 const ref=outboxTextPrefix+Buffer.from(JSON.stringify([context.projectId,owner.ownerMode,owner.ownerId,item.targetKey,item.id,sourceRevision,basisRevision])).toString('base64url');return ref.length<=65536?ref:null;
}
async function readOutboxTextReadonly({context,target,messageScope,outboxReadonly,signal}){
 invariant(typeof outboxReadonly==='function'&&typeof target.reference==='string'&&target.reference.startsWith(outboxTextPrefix)&&target.reference.length<=65536,'TARGET_MISMATCH','Exact native outgoing message reference is required.');
 const reference=target.reference,encoded=reference.slice(outboxTextPrefix.length),capturedContext={...context},owner={...messageScope},cursor=target.cursor===undefined?null:structuredClone(target.cursor);let bound;
 try{invariant(/^[A-Za-z0-9_-]+$/u.test(encoded),'TARGET_MISMATCH','Invalid message reference encoding.');const bytes=Buffer.from(encoded,'base64url');invariant(bytes.toString('base64url')===encoded,'TARGET_MISMATCH','Noncanonical message reference.');bound=JSON.parse(bytes.toString('utf8'));}catch(e){invariant(false,'TARGET_MISMATCH','Invalid native message reference.');}
 invariant(Array.isArray(bound)&&bound.length===7&&bound[0]===context.projectId&&bound[1]===owner.ownerMode&&bound[2]===owner.ownerId&&[bound[3],bound[4]].every(v=>typeof v==='string'&&v&&v.length<=4096&&!/[\r\n\0]/u.test(v))&&/^sha256:[a-f0-9]{64}$/u.test(bound[5])&&Number.isSafeInteger(bound[6])&&bound[6]>=0,'TARGET_MISMATCH','Native message reference belongs to another owner or version.');
 invariant(cursor===null||cursor&&Object.keys(cursor).length===2&&cursor.reference===reference&&Number.isSafeInteger(cursor.offset)&&cursor.offset>0,'CENTER_READ_CHANGED','Native message cursor belongs to another version.');
 const offset=cursor?.offset??0,current=await outboxReadonly(capturedContext,{signal,maxBytes:512*1024,messageIds:[bound[4]],messageScope:owner,messageTextPage:{messageId:bound[4],offset},maxMessageBytes:8192,messagePreviewBytes:8192});signal?.throwIfAborted();
 invariant(current.sourceRevision===bound[5]&&current.basisRevision===bound[6],'CENTER_READ_CHANGED','Native outgoing message changed while opening its text.');
 const queues=current.queues?.filter(q=>q.targetKey===bound[3]&&q.ownerMode===owner.ownerMode&&(owner.ownerMode==='ordinary'?q.targetKey===owner.ownerId&&q.target===null:q.target?.workspaceId===owner.ownerId));invariant(queues?.length===1,'TARGET_MISMATCH','Native message queue is outside this owner.');
 const items=queues[0].items.filter(i=>i.id===bound[4]);invariant(items.length===1,'CENTER_DETAIL_UNAVAILABLE','Native queued message is no longer retained.');const p=items[0].messagePreview;
 invariant(p?.available===true&&typeof p.text==='string','CENTER_DETAIL_UNAVAILABLE','Native outgoing message text is unavailable.');
 invariant(p.offset===offset&&Buffer.byteLength(p.text)<=8192&&p.byteLength===Buffer.byteLength(p.text)&&Buffer.from(p.text).toString('utf8')===p.text&&(p.nextOffset===null||Number.isSafeInteger(p.nextOffset)&&p.nextOffset>offset&&p.nextOffset===offset+p.text.length),'CENTER_PROVIDER_INVALID','Native text page violates its byte or cursor bound.');
 return {reference,data:{outboxMessage:{text:p.text,offset,byteLength:p.byteLength,hasMore:p.nextOffset!==null,cursor:p.nextOffset===null?null:{reference,offset:p.nextOffset},wholeMessageIncluded:offset===0&&p.nextOffset===null,source:'native-queued-message'}},sourceRevision:current.sourceRevision,coverage:{complete:current.coverage.complete===true,scope:'exact-native-outbox-message-page',issues:[]}};
}
async function readOutboxMessagePageReadonly({context,outboxReadonly,saved,page,messageScope,signal}){
 const capturedPage=structuredClone(page),capturedContext={...context},owner={ownerMode:messageScope.ownerMode,ownerId:messageScope.ownerId},sourceRevision=saved.sourceRevision,basisRevision=saved.basisRevision;
 invariant(Array.isArray(capturedPage.items)&&capturedPage.items.length<=100,'CENTER_READ_LIMIT','Native message page exceeds its bound.');
 const unavailable=(reason)=>({page:{...capturedPage,items:capturedPage.items.map(item=>({...item,messagePreview:{available:false,text:null,truncated:false,byteLength:0,fullByteLength:null,reason}}))},coverage:{complete:false,reason}});
 if(!capturedPage.items.length)return {page:capturedPage,coverage:{complete:true,requested:0,bytes:0}};
 if(typeof sourceRevision!=='string'||!/^sha256:[a-f0-9]{64}$/u.test(sourceRevision)||basisRevision!==null&&(!Number.isSafeInteger(basisRevision)||basisRevision<0))return unavailable('OUTBOX_MESSAGE_SOURCE_NOT_BOUND');
 const ids=capturedPage.items.map(item=>item.id);invariant(ids.every(id=>typeof id==='string'&&id)&&new Set(ids).size===ids.length,'TARGET_MISMATCH','Native message page has ambiguous identities.');
 let current;
 try{current=await outboxReadonly(capturedContext,{signal,maxBytes:512*1024,messageIds:ids,messageScope:owner,maxMessageBytes:64*1024,messagePreviewBytes:8192});}
 catch(error){if(signal?.aborted||['CENTER_READ_CHANGED','TARGET_MISMATCH','CENTER_PROVIDER_INVALID'].includes(error.code))throw error;return unavailable('OUTBOX_MESSAGE_PREVIEW_UNAVAILABLE');}
 signal?.throwIfAborted();invariant(current.sourceRevision===sourceRevision&&current.basisRevision===basisRevision,'CENTER_READ_CHANGED','Native outbox changed between metadata and message text.');
 invariant(Array.isArray(current.queues)&&current.queues.length<=1000,'CENTER_PROVIDER_INVALID','Native message owner returned an invalid queue snapshot.');
 const keyed=new Map();for(const queue of current.queues){const owns=queue.ownerMode===owner.ownerMode&&(owner.ownerMode==='ordinary'?queue.targetKey===owner.ownerId&&!queue.target:queue.target?.workspaceId===owner.ownerId);if(!owns)continue;for(const item of queue.items||[]){if(!ids.includes(item.id))continue;const key=JSON.stringify([queue.targetKey,item.id]);invariant(!keyed.has(key),'TARGET_MISMATCH','Native message identity is ambiguous.');keyed.set(key,item.messagePreview);}}
 let bytes=0,complete=current.messageCoverage?.complete===true;const items=capturedPage.items.map(item=>{const preview=keyed.get(JSON.stringify([item.targetKey,item.id]));if(!preview||preview.available!==true){complete=false;return {...item,messagePreview:{available:false,text:null,truncated:false,byteLength:0,fullByteLength:null,reason:preview?.reason||'OUTBOX_MESSAGE_PREVIEW_UNAVAILABLE'}};}
  invariant(typeof preview.text==='string'&&typeof preview.truncated==='boolean'&&Number.isSafeInteger(preview.byteLength)&&preview.byteLength>=0&&preview.byteLength<=8192&&Buffer.byteLength(preview.text)===preview.byteLength,'CENTER_PROVIDER_INVALID','Native message preview has invalid bounded bytes.');bytes+=preview.byteLength;invariant(bytes<=64*1024,'CENTER_READ_LIMIT','Native message page exceeds its text byte budget.');if(preview.truncated)complete=false;
  const reference=preview.truncated?outboxTextReference(capturedContext,owner,item,sourceRevision,basisRevision):null;return {...item,messagePreview:{...Object.fromEntries(['source','available','text','truncated','byteLength','fullByteLength','attachmentCount','hasCanvasContext','reason'].filter(key=>preview[key]!==undefined).map(key=>[key,preview[key]])),...(reference?{reference}:{})}};});
 return {page:{...capturedPage,items},coverage:{complete,requested:ids.length,bytes,maximumBytes:64*1024}};
}
async function readOrdinaryThreadSection({registry,context,target,usageForContext=null,outboxReadonly=null,journalReadonly=null,futureSettingsReadonly=null}){
 const {signal,section}=target,threadId=target.threadId??target.ownerId;
 invariant(target.nativeKind==='ordinary-thread'&&target.ownerId===threadId,'TARGET_MISMATCH','Exact ordinary native thread is required.');
 const options={signal,withSnapshot:['overview','chats','result'].includes(section)},load=()=>registry.readThreadReadonly(context.sourceRoot,threadId,options),source=await load(),issues=[...source.coverage.issues];let revision=source.sourceRevision,data,selectedTurnId;const page=values=>savedPage(values,target,revision);
 if(target.reference!==undefined){
  if(typeof target.reference==='string'&&target.reference.startsWith(outboxTextPrefix)){
   invariant(section==='work'&&target.turnId===undefined,'TARGET_MISMATCH','Queued message text needs its ordinary conversation scope.');const value=await readOutboxTextReadonly({context,target,messageScope:{ownerMode:'ordinary',ownerId:threadId},outboxReadonly,signal});invariant(source.sourceRevision===(await load()).sourceRevision,'CENTER_READ_CHANGED','Native thread changed while opening outgoing message text.');return {projectId:context.projectId,nativeProjectId:context.projectId,ownerType:'ordinary-chat',nativeKind:'ordinary-thread',ownerId:threadId,threadId,section,...value};
  }
  invariant(section==='materials'&&target.turnId===undefined,'TARGET_MISMATCH','Material reference needs its retained thread scope.');
  const result=await registry.readMaterialReadonly(context.sourceRoot,threadId,{reference:target.reference,signal});
  invariant(source.sourceRevision===(await load()).sourceRevision,'CENTER_READ_CHANGED','Native thread changed while opening material.');
  return {projectId:context.projectId,nativeProjectId:context.projectId,ownerType:'ordinary-chat',nativeKind:'ordinary-thread',ownerId:threadId,threadId,section,reference:result.reference,data:{document:result.document},sourceRevision:result.sourceRevision,coverage:result.coverage};
 }
 let journal=null,messages=source.snapshot?.messages??[],retainedTurns=null,turnRetention=null;
 if(usageForContext&&(section==='changes'||section==='work'&&target.list==='turns')){
  const saved=await usageForContext(context).readReadonly(context.sourceRoot,{threadIds:[threadId],signal}),records=saved.records.filter(record=>record.threadId===threadId&&!record.taskId&&!record.runId);
  if(target.turnId!==undefined)invariant(records.some(record=>record.turnId===target.turnId),'CENTER_DETAIL_UNAVAILABLE','Exact ordinary turn work facts were not retained.');
  const selected=target.turnId===undefined?records:records.filter(record=>record.turnId===target.turnId);
  selectedTurnId=target.turnId;retainedTurns=selected.map(record=>({threadId,turnId:record.turnId,startedAt:record.startedAt??null,completedAt:record.completedAt??null,status:record.status??null,resultSummary:record.resultSummary??null,activityCategories:record.activities??null,recordedCodeStats:record.codeStats??null}));turnRetention=saved.coverage;
  revision=savedRevision([source.sourceRevision,retainedTurns]);
  invariant(source.sourceRevision===(await load()).sourceRevision,'CENTER_READ_CHANGED','Ordinary ownership changed during turn work observation.');
 }
 if(journalReadonly&&['overview','chats','result','events','errors'].includes(section)){
  journal=await journalReadonly(context,threadId,{signal,maxBytes:8*1024*1024});
  invariant(journal.threadId===threadId,'TARGET_MISMATCH','Journal belongs to another native thread.');
  invariant(source.sourceRevision===(await load()).sourceRevision,'CENTER_READ_CHANGED','Ordinary ownership/snapshot changed during journal observation.');
  if(journal.hasJournal){
   // The journal supplements retained snapshot messages by exact native ID. It
   // does not establish the first server request or a complete server history.
   const byId=new Map(messages.map(message=>[message.id,{...message}]));
   for(const message of journal.messages)byId.set(message.id,{...byId.get(message.id),...message});
   messages=[...byId.values()];revision=savedRevision([source.sourceRevision,journal.sourceRevision]);
   for(let i=issues.length-1;i>=0;i--)if(issues[i].code==='THREAD_SNAPSHOT_NOT_RECORDED')issues.splice(i,1);
   issues.push(...journal.coverage.issues);
  }
  if(target.turnId!==undefined){
   invariant(journal.events.some(event=>event.turnId===target.turnId)||messages.some(message=>message.turnId===target.turnId),'CENTER_DETAIL_UNAVAILABLE','Exact ordinary turn was not retained.');
   selectedTurnId=target.turnId;messages=messages.filter(message=>message.turnId===target.turnId);
  }
 }
 if(['statistics','settings'].includes(section)&&usageForContext){
  const saved=await usageForContext(context).readReadonly(context.sourceRoot,{threadIds:[threadId],signal}),records=saved.records.filter(record=>record.threadId===threadId&&!record.taskId&&!record.runId);
  if(target.turnId!==undefined)invariant(records.some(record=>record.turnId===target.turnId),'CENTER_DETAIL_UNAVAILABLE','Exact native ordinary turn statistics were not retained.');
  const selected=target.turnId===undefined?records:records.filter(record=>record.turnId===target.turnId);
  selectedTurnId=target.turnId;
  // Native owner read fixes the thread scope; retained rows do not establish
  // the number of all server turns, nor does a selected model prove delivery.
  revision=savedRevision([source.sourceRevision,selected]);
  if(section==='statistics'){
   const expectedTurns=selected.map(record=>({projectId:context.projectId,threadId,turnId:record.turnId})),samples=selected.filter(record=>record.usage?.counterBasis==='explicit-last').map(record=>({...record,projectId:context.projectId,source:'native-usage-statistics'}));
   data={threadId,usage:aggregateNativeTurnUsage({expectedTurns,samples,sourceComplete:false}),turns:page(selected.map(record=>({threadId,turnId:record.turnId,startedAt:record.startedAt??null,completedAt:record.completedAt??null,durationMs:record.durationMs??null,status:record.status??null}))),retention:saved.coverage,spendTotal:null};
  }else data={threadId,historical:page(selected.map(record=>({threadId,turnId:record.turnId,startedAt:record.startedAt??null,status:record.status??null,...(record.taskId?{taskId:record.taskId,runId:record.runId}:{}),configured:{modelId:record.modelId??null,reasoningEffort:record.reasoningEffort??null},providerModelConfirmed:false,...(()=>{const issued=require('./turn-request-builder').verifiedOrdinaryIssuedSettings(record.issuedSettings,{threadId,modelId:record.modelId??null,reasoningEffort:record.reasoningEffort??null});if(record.issuedSettings&&!issued)issues.push({code:'ORDINARY_ISSUED_SETTINGS_INVALID',turnId:record.turnId});return {issuedSettings:issued,instructionTextRetained:false};})()}))),future:null,providerModelConfirmed:false};
  issues.push({code:section==='statistics'?'ORDINARY_FULL_TURN_USAGE_HISTORY_UNKNOWN':'ORDINARY_DELIVERED_INSTRUCTIONS_NOT_RETAINED'});
  if(section==='settings'&&futureSettingsReadonly){
   const future=await futureSettingsReadonly(context,{signal});
   invariant(future?.scope==='application-ordinary-defaults'&&typeof future.coverage?.complete==='boolean','CENTER_PROVIDER_INVALID','Ordinary future settings need their native application owner.');
   data.future=future;issues.push(...future.coverage.issues);
   // Future preference changes must not invalidate a historical turn page.
  }
  invariant(source.sourceRevision===(await load()).sourceRevision,'CENTER_READ_CHANGED','Ordinary ownership changed while reading statistics.');
 }else if(section==='overview'){
  data={threadId,title:journal?.title??source.snapshot?.title??null,updatedAt:journal?.events.at(-1)?.at??source.snapshot?.updatedAt??null,originalRequest:null,firstRetainedUserMessage:messages.find(message=>message.role==='user')??null,pendingTurnIds:journal?.pendingTurnIds??null,owner:source.owner,documentReferences:source.documentReferences,threadMaterials:source.threadMaterials};issues.push({code:'ORDINARY_TASK_INPUT_NOT_FROZEN_IN_LOCAL_SNAPSHOT'});
 }else if(section==='chats'){
  invariant(target.channel===undefined||target.channel==='ordinary','TARGET_MISMATCH','Native ordinary conversation has no worker role channels.');
  data={threadId,channel:'ordinary',messages:page(messages),source:journal?.hasJournal?'saved-native-snapshot-and-recovery-journal':'saved-native-chat-snapshot',pendingTurnIds:journal?.pendingTurnIds??null,retention:journal?.coverage??source.coverage,fullThreadHistoryKnown:false};issues.push({code:'ORDINARY_FULL_THREAD_HISTORY_NOT_CONNECTED'});
 }else if(section==='materials'){
  const list=target.list??'sources';invariant(['sources','documents'].includes(list),'TARGET_MISMATCH','Unknown native ordinary material list.');
  const kind=list==='sources'?'material':'document',items=list==='sources'?source.threadMaterials:source.documentReferences,{materialReferenceReadonly,materialTextPreviewSupportedReadonly}=require('./thread-registry');
  data={list,materials:page(items.map(item=>({...item,reference:materialTextPreviewSupportedReadonly(kind,item)?materialReferenceReadonly(context.sourceRoot,threadId,kind,item):null,contentAvailability:'not-read',versionBasis:'retained-metadata-current-original-unverified'}))),counts:{sources:source.threadMaterials.length,documents:source.documentReferences.length}};
 }
 else if(section==='result'){data={messages:page(messages.filter(message=>message.role==='assistant')),finalResult:null};issues.push({code:'ORDINARY_SAVED_REPLIES_NOT_TASK_COMPLETION_PROOF'});}
 else if(section==='work'){
  const list=target.list??'outbox';invariant(['turns','outbox'].includes(list),'TARGET_MISMATCH','Unknown ordinary work list.');
  data={list,plan:null,outbox:null,turns:retainedTurns===null?null:page(retainedTurns),turnRetention};issues.push({code:'ORDINARY_FULL_EXECUTION_ACTIVITY_NOT_RETAINED'});
  if(list==='outbox'&&outboxReadonly){const saved=await outboxReadonly(context,{signal,maxBytes:512*1024}),queues=saved.queues.filter(queue=>queue.ownerMode==='ordinary'&&queue.targetKey===threadId),messages=queues.flatMap(queue=>queue.items.map(item=>({...item,targetKey:queue.targetKey,paused:queue.paused,pauseReason:queue.pauseReason,draining:queue.draining})));revision=savedRevision([source.sourceRevision,saved.coverage.live,queues]);const messageView=await readOutboxMessagePageReadonly({context,outboxReadonly,saved,page:savedPage(messages,target,revision),messageScope:{ownerMode:'ordinary',ownerId:threadId},signal});data.outbox={basisRevision:saved.basisRevision??null,queues:queues.map(({items,...queue})=>({...queue,pendingMessages:items.length})),live:saved.coverage.live===true,savedOnly:saved.coverage.savedOnly===true,messages:messageView.page,messageCoverage:messageView.coverage,coverage:{complete:saved.coverage.complete&&messageView.coverage.complete,scope:'native-thread'}};if(!saved.coverage.complete)issues.push({code:'ORDINARY_OUTBOX_OBSERVATION_PARTIAL'});if(!messageView.coverage.complete)issues.push({code:'ORDINARY_OUTBOX_MESSAGE_PREVIEW_PARTIAL'});invariant(source.sourceRevision===(await load()).sourceRevision,'CENTER_READ_CHANGED','Ordinary ownership changed during outbox observation.');}
  else if(list==='outbox')issues.push({code:'ORDINARY_OUTBOX_OBSERVATION_UNAVAILABLE'});
 }
 else if(section==='events'){
  data={events:journal?.hasJournal?page(journal.events.filter(event=>target.turnId===undefined||event.turnId===target.turnId).map(({userMessage,assistantMessages,...event})=>({...event,source:'native-chat-recovery-journal'}))):null,pendingTurnIds:journal?.pendingTurnIds??null,retention:journal?.coverage??null};
  issues.push({code:journal?.hasJournal?'ORDINARY_JOURNAL_BOUNDARIES_NOT_FULL_ACTIVITY':'ORDINARY_NATIVE_EVENTS_NOT_CONNECTED'});
 }
 else if(section==='errors'){
  data={errors:journal?.hasJournal?page(journal.events.filter(event=>(target.turnId===undefined||event.turnId===target.turnId)&&event.type==='turn-terminal'&&(event.status==='failed'||event.error)).map(event=>({eventId:event.eventId,threadId,turnId:event.turnId,at:event.at,status:event.status,error:event.error,source:'native-chat-recovery-journal'}))):null,retention:journal?.coverage??null};
  issues.push({code:journal?.hasJournal?'ORDINARY_JOURNAL_ERRORS_NOT_FULL_INCIDENT_HISTORY':'ORDINARY_NATIVE_INCIDENTS_NOT_CONNECTED'});
 }
 else if(section==='changes'){data={changedFiles:null,turns:retainedTurns===null?null:page(retainedTurns),turnRetention,currentTreeVerified:false};issues.push({code:'ORDINARY_RETAINED_CODE_COUNTERS_NOT_FILE_PATHS_OR_CURRENT_DIFF'});}
 else if(section==='statistics'){data={usage:null,spendTotal:null};issues.push({code:'ORDINARY_EXACT_TURN_USAGE_NOT_CONNECTED'});}
 else if(section==='settings'){data={historical:null,future:null,providerModelConfirmed:false};issues.push({code:'ORDINARY_EXACT_TURN_SETTINGS_NOT_CONNECTED'});}
 else if(section==='checks'){data={checks:null,currentSourceVerified:false};issues.push({code:'ORDINARY_EXACT_CHECK_SUBJECT_NOT_CONNECTED'});}
 else throw Object.assign(new Error('Unknown ordinary conversation section.'),{code:'CENTER_SECTION_UNAVAILABLE'});
 return {projectId:context.projectId,nativeProjectId:context.projectId,ownerType:'ordinary-chat',nativeKind:'ordinary-thread',ownerId:threadId,threadId,...(selectedTurnId!==undefined?{turnId:selectedTurnId}:{}),section,data,sourceRevision:savedRevision([revision,section]),coverage:{complete:source.coverage.complete&&!issues.length,issues,source:source.coverage.source}};
}
module.exports={readOrdinaryThreadSection,readOutboxMessagePageReadonly,readOutboxTextReadonly};
