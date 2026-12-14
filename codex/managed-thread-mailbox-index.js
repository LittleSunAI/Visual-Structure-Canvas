'use strict';
const {readJson,writeJsonAtomic,withLock}=require('../idea-architect/atomic-store');
const {fingerprint,safeId}=require('../project-content/contracts');
const requireIndex=(value,message)=>{if(!value)throw Object.assign(Error(message),{code:'NATIVE_MAILBOX_UNCONFIRMED'});};

// Ordered pending message references beside the native snapshot. There are no
// tasks, phases, model dispatch rules or second copies of delivered text here.
// Each message receipt carries the payload until native acknowledgement.
class ManagedThreadMailboxIndex {
 constructor({file,identity,check}){Object.assign(this,{file,identity,check});}
 async read(){
  await this.check();const value=await readJson(this.file,null);await this.check();
  if(value){
   requireIndex(value.version===1&&fingerprint(value.identity)===fingerprint(this.identity)&&Array.isArray(value.pending)&&value.pending.length<=10000,'Native mailbox order belongs to another owner or is invalid.');
   const ids=new Set();for(const row of value.pending){safeId(row.messageId);requireIndex(/^[a-f0-9]{64}$/u.test(row.textHash)&&!ids.has(row.messageId),'Native mailbox order contains a corrupt or duplicate reference.');ids.add(row.messageId);}
  }
  return value;
 }
 async link(messageId,textHash){
  return withLock(`${this.file}.control`,async()=>{
   const value=await this.read()||{version:1,identity:this.identity,pending:[]},prior=value.pending.find(row=>row.messageId===messageId);
   requireIndex(!prior||prior.textHash===textHash,'Native mailbox order message was reused.');
   if(!prior){requireIndex(value.pending.length<10000,'Native mailbox pending references exceed the bounded limit.');value.pending.push({messageId,textHash});await this.check();await writeJsonAtomic(this.file,value);}
   await this.check();
  });
 }
 async first(messageId,{legacySending=false}={}){
  const value=await this.read();requireIndex(value?value.pending[0]?.messageId===messageId:legacySending,'Earlier native mailbox delivery must be confirmed before the next message.');
 }
 async finish(messageId){
  return withLock(`${this.file}.control`,async()=>{
   const value=await this.read();if(!value||!value.pending.some(row=>row.messageId===messageId))return;
   requireIndex(value.pending[0].messageId===messageId,'Mailbox acknowledgement cannot reorder pending messages.');
   value.pending.shift();await this.check();await writeJsonAtomic(this.file,value);await this.check();
  });
 }
 async pending(){return (await this.read())?.pending||[];}
}
module.exports={ManagedThreadMailboxIndex};
