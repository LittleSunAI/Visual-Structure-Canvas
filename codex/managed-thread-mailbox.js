"use strict";
const path=require('node:path');
const crypto=require('node:crypto');
const {readJson,writeJsonAtomic,withLock}=require('../idea-architect/atomic-store');
const {findInjectedMailboxMessage,findNativeMailboxPayload}=require('./thread-mailbox-journal');
const {mailboxPayload}=require('./thread-mailbox-payload');
const {ManagedThreadMailboxIndex}=require('./managed-thread-mailbox-index');

const hash=text=>crypto.createHash('sha256').update(text).digest('hex');
const canonical=value=>JSON.stringify(value,(_key,item)=>item&&typeof item==='object'&&!Array.isArray(item)?Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]])):item);
function requireMailbox(condition,message){if(!condition)throw Object.assign(new Error(message),{code:'NATIVE_MAILBOX_UNCONFIRMED'});}
function itemText(item){return typeof item.text==='string'?item.text:[...(item.content||[]),...(item.input||[])].filter(part=>typeof part?.text==='string').map(part=>part.text).join('\n');}

// Pending delivery belongs beside the existing native thread snapshot. A native
// ACK never discards the sole bytes before the SDK history has published them.
// Once history is confirmed, only its addressed receipt remains here.
// No model start, scheduler, thread resume, owner transfer or source edit.
class ManagedThreadMailbox {
 constructor({registry,getRpc}){Object.assign(this,{registry,getRpc});}
 async address(request){
  const {projectRoot,threadId,owner,messageId,validate,nativeCwd}=request;
  requireMailbox(typeof projectRoot==='string'&&path.isAbsolute(projectRoot)&&typeof threadId==='string'&&threadId&&['project-content','project-workflow'].includes(owner?.kind)&&owner.ownerId&&owner.taskId&&owner.role&&typeof validate==='function','Mailbox requires its complete trusted native owner and boundary guard.');
  requireMailbox(typeof messageId==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/u.test(messageId)&&!/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/iu.test(messageId),'Mailbox message ID is invalid.');
  requireMailbox(nativeCwd===undefined||typeof nativeCwd==='string'&&path.isAbsolute(nativeCwd),'Native mailbox cwd must come from its captured host binding.');
  const check=async()=>{await validate();await this.registry.assertThreadOwner(projectRoot,threadId,owner);await validate();};
  await check();
  const snapshot=this.registry.snapshotFilePath(projectRoot,threadId),identity={version:1,projectRoot,threadId,owner,messageId,...(nativeCwd===undefined?{}:{nativeCwd})};
  const {messageId:_message,...indexIdentity}=identity,index=new ManagedThreadMailboxIndex({file:`${snapshot}.mailbox-index.json`,identity:indexIdentity,check});
  return {check,index,file:path.join(`${snapshot}.mailbox`,`${messageId}.json`),identity};
 }
 verify(saved,identity){
  requireMailbox(saved&&canonical({version:saved.version,projectRoot:saved.projectRoot,threadId:saved.threadId,owner:saved.owner,messageId:saved.messageId,...(saved.nativeCwd===undefined?{}:{nativeCwd:saved.nativeCwd})})===canonical(identity)&&/^[a-f0-9]{64}$/u.test(saved.textHash)&&['queued','sending','delivered'].includes(saved.state),'Mailbox receipt has a different identity or invalid state.');
  if(saved.state!=='delivered'||saved.text!==undefined)requireMailbox(typeof saved.text==='string'&&hash(saved.text)===saved.textHash,'Pending mailbox text changed.');
  if(saved.state!=='queued')requireMailbox(saved.delivery?.mode==='steer'&&typeof saved.delivery.turnId==='string'&&saved.delivery.turnId||saved.delivery?.mode==='inject'&&(saved.delivery.turnId===null||typeof saved.delivery.turnId==='string'&&saved.delivery.turnId),'Mailbox delivery receipt is invalid.');
 }
 async pending(request){
  const {index}=await this.address(request);
  return index.pending(); // References only; no provider IO or text copy.
 }
 async inspectReadonly({projectRoot,threadId,owner,messageId,nativeCwd,expectedPayloadHash,signal}){
  const {value:saved,sourceRevision}=await this.registry.readMailboxReceiptReadonly(projectRoot,threadId,{owner,messageId,signal});
  const identity={version:1,projectRoot,threadId,owner,messageId,...(nativeCwd===undefined?{}:{nativeCwd})};
  this.verify(saved,identity);
  if(saved.text!==undefined)requireMailbox(expectedPayloadHash===`sha256:${hash(JSON.stringify(saved.text))}`,'Saved mailbox text differs from its immutable native command.');
  // Never reconcile, prune, lock or query a whole remote history on a Center
  // read. Pruned text needs a separate addressed native history reader.
  return {messageId,state:saved.state,text:saved.text??null,nativeReceived:saved.state==='delivered',modelCompleted:false,historyPending:saved.text===undefined,sourceRevision};
 }
 async confirmed(request){
  const {file,check,index,identity}=await this.address(request);
  return withLock(`${file}.control`,async()=>{
   await check();const saved=await readJson(file,null);if(!saved)return null;this.verify(saved,identity);
   if(saved.state!=='delivered')return null;
   // A durable native ACK can replay without an active model. Repair only
   // its pending-order link; queued/sending are never promoted by this read.
   await index.finish(identity.messageId);await check();
   return {messageId:identity.messageId,state:'delivered',delivery:saved.delivery};
  });
 }
 async inspect(request){
  const {file,check,identity}=await this.address(request);await check();const saved=await readJson(file,null);this.verify(saved,identity);await check();
  if(saved.state!=='delivered'){
   if(request.expectedPayloadHash!==undefined)requireMailbox(request.expectedPayloadHash===`sha256:${hash(JSON.stringify(saved.text))}`,'Pending text differs from its immutable native command.');
   return {messageId:identity.messageId,state:saved.state,text:saved.text,nativeReceived:false,modelCompleted:false};
  }
  let cursor=null;const cursors=new Set(),matches=[];
  do{
   await check();const page=await this.getRpc().request('thread/items/list',{threadId:identity.threadId,cursor,limit:100,sortDirection:'desc'});await check();
   requireMailbox(Array.isArray(page?.data)&&page.data.length<=100,'Native mailbox history is unavailable.');
   for(const entry of page.data)if(entry?.item?.type==='userMessage'){
    const payload=mailboxPayload(itemText(entry.item),identity.messageId,saved.textHash);
    if(payload){requireMailbox(typeof entry.item.id==='string'&&entry.item.id,'Native user message has no identity.');matches.push({...payload,itemId:entry.item.id,turnId:entry.turnId||null});}
   }
   cursor=page.nextCursor??null;requireMailbox(cursor===null||typeof cursor==='string'&&cursor&&!cursors.has(cursor)&&cursors.size<100,'Native mailbox history cursor is invalid.');if(cursor)cursors.add(cursor);
  }while(cursor);
  requireMailbox(matches.length<=1,'Delivered native mailbox text is ambiguous.');
  const actual=matches[0]||(saved.delivery.mode==='inject'?await findNativeMailboxPayload({rpc:this.getRpc(),projectRoot:identity.nativeCwd||identity.projectRoot,threadId:identity.threadId,messageId:identity.messageId,textHash:saved.textHash,check}):null);
  // A successful steer ACK may precede the SDK history item. Preserve that
  // ACK without inventing text, an answer, a resend or another native turn.
  if(!actual&&request.allowPendingHistory===true){
   if(saved.text!==undefined&&request.expectedPayloadHash!==undefined)requireMailbox(request.expectedPayloadHash===`sha256:${hash(JSON.stringify(saved.text))}`,'Retained ACK text differs from its immutable command.');
   await check();return {messageId:identity.messageId,state:'delivered',text:saved.text||'',nativeReceived:true,modelCompleted:false,historyPending:true};
  }
  requireMailbox(actual,'Delivered mailbox text is unavailable in its native history.');
  requireMailbox(saved.delivery.mode!=='steer'||actual.turnId===saved.delivery.turnId,'Delivered mailbox text belongs to another native turn.');
  if(request.expectedPayloadHash!==undefined)requireMailbox(request.expectedPayloadHash===`sha256:${hash(JSON.stringify(actual.text))}`,'Native text differs from its immutable command payload.');
  await check();return {messageId:identity.messageId,state:'delivered',...actual,nativeReceived:true,modelCompleted:false};
 }
 async reconcile(request){
  const {file,check,index,identity}=await this.address(request);
  return withLock(`${file}.control`,async()=>{
   await check();const saved=await readJson(file,null);if(!saved)return null;this.verify(saved,identity);
   if(saved.state==='queued')return null;
   if(saved.state==='delivered'){await index.finish(identity.messageId);await check();return {messageId:identity.messageId,state:'delivered',delivery:saved.delivery};}
   if(request.expectedPayloadHash!==undefined)requireMailbox(request.expectedPayloadHash===`sha256:${hash(JSON.stringify(saved.text))}`,'Unknown message differs from its immutable command payload.');
   // Prove only an already attempted native send. No live runtime/model grant
   // or new delivery boundary is needed, and absence never authorizes resend.
   const text=`${saved.text}\n\nCanvas mailbox ${identity.messageId} ${saved.textHash}`;
   const actual=await this.findDelivered(identity.threadId,text,check)||(saved.delivery.mode==='inject'?await findInjectedMailboxMessage({rpc:this.getRpc(),projectRoot:identity.nativeCwd||identity.projectRoot,threadId:identity.threadId,text,check}):null);
   requireMailbox(actual,'Prior mailbox delivery has no conclusive native acknowledgement.');
   requireMailbox(saved.delivery.mode!=='steer'||actual.turnId===saved.delivery.turnId,'Prior mailbox delivery belongs to another native turn.');
   const {text:_pending,...receipt}=saved,delivery={...saved.delivery,...actual,reconciled:true};await check();await writeJsonAtomic(file,{...receipt,state:'delivered',delivery});await index.finish(identity.messageId);await check();return {messageId:identity.messageId,state:'delivered',delivery};
  });
 }
 async enqueue(request){
  requireMailbox(typeof request.text==='string'&&request.text.trim()&&request.text.length<=32768,'Mailbox text must be bounded and nonempty.');
  const {file,check,index,identity}=await this.address(request);
  return withLock(`${file}.control`,async()=>{
   await check();let saved=await readJson(file,null);
   if(saved){this.verify(saved,identity);requireMailbox(saved.textHash===hash(request.text),'Mailbox message ID was reused with different text.');}
   else{saved={...identity,text:request.text,textHash:hash(request.text),state:'queued'};await check();await writeJsonAtomic(file,saved);}
   if(saved.state!=='delivered')await index.link(identity.messageId,saved.textHash);else await index.finish(identity.messageId);
   await check();return {messageId:identity.messageId,state:saved.state};
  });
 }
 async findDelivered(threadId,text,check){
  let cursor=null;const seen=new Set(),matches=[];
  do{
   await check();const page=await this.getRpc().request('thread/items/list',{threadId,cursor,limit:100,sortDirection:'desc'});await check();
   requireMailbox(Array.isArray(page?.data)&&page.data.length<=100,'Native mailbox history is unavailable.');
   for(const entry of page.data)if(entry?.item?.type==='userMessage'&&itemText(entry.item)===text){requireMailbox(typeof entry.item.id==='string'&&entry.item.id,'Native user message has no identity.');matches.push({itemId:entry.item.id,turnId:entry.turnId||null});}
   cursor=page.nextCursor??null;requireMailbox(cursor===null||typeof cursor==='string'&&cursor&&!seen.has(cursor)&&seen.size<100,'Native mailbox history cursor is invalid.');if(cursor)seen.add(cursor);
  }while(cursor);
  requireMailbox(matches.length<=1,'Mailbox delivery is ambiguous in native history.');return matches[0]||null;
 }
 async prunePublished({file,check,identity,saved}){
  let actual,guardFailed=false;
  const guarded=async()=>{try{await check();}catch(error){guardFailed=true;throw error;}};
  try{actual=await this.findDelivered(identity.threadId,`${saved.text}\n\nCanvas mailbox ${identity.messageId} ${saved.textHash}`,guarded);}
  catch(error){
   // This optional read only removes redundant bytes after a durable ACK.
   // SDK/history faults retain those bytes; owner/admission failures still fail.
   if(guardFailed)throw error;await check();return false;
  }
  if(!actual)return false; // ACK may precede history or an interrupted delivery.
  requireMailbox(saved.delivery.mode!=='steer'||actual.turnId===saved.delivery.turnId,'Published mailbox text belongs to another native turn.');
  await check();const {text:_pending,...receipt}=saved;await writeJsonAtomic(file,receipt);await check();return true;
 }
 async deliver(request){
  const {file,check,index,identity}=await this.address(request);
  requireMailbox(request.mode==='steer'&&typeof request.expectedTurnId==='string'&&request.expectedTurnId||request.mode==='inject'&&request.expectedTurnId===null,'Mailbox needs an explicit native boundary; it cannot select or start a turn.');
  return withLock(`${file}.control`,async()=>{
   await check();let saved=await readJson(file,null);this.verify(saved,identity);
   if(request.expectedPayloadHash!==undefined&&saved.state!=='delivered')requireMailbox(request.expectedPayloadHash===`sha256:${hash(JSON.stringify(saved.text))}`,'Pending message differs from its immutable command payload.');
   if(request.text!==undefined)requireMailbox(typeof request.text==='string'&&hash(request.text)===saved.textHash,'Delivery text differs from the captured mailbox message.');
   if(saved.state==='delivered'){await index.finish(identity.messageId);return {messageId:identity.messageId,state:'delivered',delivery:saved.delivery};}
   await index.first(identity.messageId,{legacySending:saved.state==='sending'});
   const text=`${saved.text}\n\nCanvas mailbox ${identity.messageId} ${saved.textHash}`;
   const finish=async delivery=>{await check();saved={...saved,state:'delivered',delivery};await writeJsonAtomic(file,saved);await index.finish(identity.messageId);await check();await this.prunePublished({file,check,identity,saved});return {messageId:identity.messageId,state:'delivered',delivery};};
   if(saved.state==='sending'){
    // A missing ACK may still arrive after reconnect. Absence in history is
    // not permission to repeat an injection/steer against a different turn.
    const actual=await this.findDelivered(identity.threadId,text,check)
      || (saved.delivery?.mode==='inject' ? await findInjectedMailboxMessage({rpc:this.getRpc(),projectRoot:identity.nativeCwd||identity.projectRoot,threadId:identity.threadId,text,check}) : null);
    requireMailbox(actual,'Prior mailbox delivery has no conclusive native acknowledgement.');
    requireMailbox(saved.delivery.mode!=='steer'||actual.turnId===saved.delivery.turnId,'Prior mailbox steer was found in a different turn.');
    return finish({...saved.delivery,...actual,reconciled:true});
   }
   saved={...saved,state:'sending',delivery:{mode:request.mode,turnId:request.expectedTurnId}};
   await check();await writeJsonAtomic(file,saved);await check();
   if(request.mode==='steer'){
    const response=await this.getRpc().request('turn/steer',{threadId:identity.threadId,expectedTurnId:request.expectedTurnId,input:[{type:'text',text}]});
    requireMailbox(response?.turnId===request.expectedTurnId,'Native steer ACK belongs to a different turn.');
   }else await this.getRpc().request('thread/inject_items',{threadId:identity.threadId,items:[{type:'message',role:'user',content:[{type:'input_text',text}]}]});
   return finish(saved.delivery);
  });
 }
}
module.exports={ManagedThreadMailbox};
