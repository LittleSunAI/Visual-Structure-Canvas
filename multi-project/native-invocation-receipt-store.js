"use strict";
const fs=require("node:fs/promises"),path=require("node:path"),{createHash}=require("node:crypto"),{AtomicJsonStore}=require("./atomic-json-store");

// References and ACKs only. Native stores retain task payloads and documents.
class NativeInvocationReceiptStore{
 constructor({rootForProject}){this.rootForProject=rootForProject;this.tails=new Map();}
 directory(projectId){return path.join(this.rootForProject(String(projectId)),"execution-cycles");}
 file(projectId,operationId){return path.join(this.directory(projectId),createHash("sha256").update(String(operationId)).digest("hex")+".json");}
 read(projectId,operationId){return new AtomicJsonStore({filePath:this.file(projectId,operationId)}).read(null);}
 executionContextFile(projectId){return path.join(this.rootForProject(String(projectId)),'execution-context.json');}
 async #checkExecutionContextPath(projectId){
  for(const target of [path.resolve(this.rootForProject(String(projectId))),this.executionContextFile(projectId)])try{if((await fs.lstat(target)).isSymbolicLink())throw Object.assign(Error('Linked native execution context is unavailable.'),{code:'NATIVE_EXECUTION_CONTEXT_INVALID'});}catch(error){if(error.code!=='ENOENT')throw error;}
 }
 #executionReference(projectId,ref){
  if(ref?.projectId!==String(projectId)||!['project-cleanup','project-logging'].includes(ref.ownerType)||typeof ref.ownerId!=='string'||!ref.ownerId||ref.ownerId.length>200||typeof ref.commandId!=='string'||!ref.commandId||ref.commandId.length>200||typeof ref.jobId!=='string'||!ref.jobId||ref.jobId.length>200||!Number.isSafeInteger(ref.attempt)||ref.attempt<1||!ref.nativeRef||Object.values(ref.nativeRef).some(value=>typeof value!=='string'||!value||value.length>1024))throw Object.assign(Error('Invalid confirmed native execution reference.'),{code:'TARGET_MISMATCH'});
  const expectedKeys=ref.ownerType==='project-cleanup'?['operationId','sessionId']:['invocationId','operationId'];
  if(JSON.stringify(Object.keys(ref.nativeRef).sort())!==JSON.stringify(expectedKeys)||ref.ownerId!==(ref.ownerType==='project-cleanup'?ref.nativeRef.sessionId:ref.nativeRef.operationId))throw Object.assign(Error('Native execution owner reference changed.'),{code:'TARGET_MISMATCH'});
  return {projectId:String(projectId),ownerType:ref.ownerType,ownerId:ref.ownerId,commandId:ref.commandId,jobId:ref.jobId,attempt:ref.attempt,nativeRef:{...ref.nativeRef}};
 }
 async #executionReceipt(projectId,ref,options={}){
  const operationId=ref.ownerType==='project-cleanup'?ref.nativeRef.operationId:ref.nativeRef.invocationId,receipt=await this.readReadonly(projectId,operationId,options);
  if(!receipt||receipt.commandId!==ref.commandId||(ref.ownerType==='project-cleanup'?(receipt.sessionId!==ref.ownerId||receipt.operationId!==ref.nativeRef.operationId):(receipt.operationId!==ref.ownerId||receipt.invocationId!==ref.nativeRef.invocationId)))throw Object.assign(Error('Confirmed native execution receipt is unavailable or changed.'),{code:'TARGET_MISMATCH'});
  return receipt;
 }
 // Minimal durable pointer to an already authoritative invocation. Queueing,
 // opening a chat, reading history and Advisor messages never call this commit.
 async recordExecutionContext(projectId,ref){
  const reference=this.#executionReference(projectId,ref);
  await this.#checkExecutionContextPath(projectId);
  return this.updateFile(this.executionContextFile(projectId),async saved=>{
   const receipt=await this.#executionReceipt(projectId,reference);
   await this.#checkExecutionContextPath(projectId);
   if(receipt.state!=='started'||receipt.effectStopped!==false||receipt.kind==='advisor')throw Object.assign(Error('Execution context requires confirmed native dispatch.'),{code:'NATIVE_EXECUTION_NOT_STARTED'});
   if(saved&&(saved.schemaVersion!==1||saved.projectId!==String(projectId)||!Number.isSafeInteger(saved.revision)||saved.revision<1))throw Object.assign(Error('Native execution context is invalid.'),{code:'NATIVE_EXECUTION_CONTEXT_INVALID'});
   if(saved&&JSON.stringify(saved.reference)===JSON.stringify(reference))return saved;
   if(saved?.revision===Number.MAX_SAFE_INTEGER)throw Object.assign(Error('Native execution revision overflow.'),{code:'NATIVE_EXECUTION_CONTEXT_INVALID'});
   return {schemaVersion:1,projectId:String(projectId),revision:(saved?.revision||0)+1,reference};
  },{maxBytes:16*1024});
 }
 async readExecutionContextReadonly(projectId,{ownerType,signal}={}){
  const file=this.executionContextFile(projectId),check=()=>this.#checkExecutionContextPath(projectId);
  await check();const store=new AtomicJsonStore({filePath:file}),value=await store.readBounded(null,{signal,maxBytes:16*1024});await check();if(!value)return null;
  if(value.schemaVersion!==1||value.projectId!==String(projectId)||!Number.isSafeInteger(value.revision)||value.revision<1||value.reference?.ownerType!==ownerType)throw Object.assign(Error('Native execution context scope changed.'),{code:'TARGET_MISMATCH'});
  const reference=this.#executionReference(projectId,value.reference),receipt=await this.#executionReceipt(projectId,reference,{signal});if(receipt.kind==='advisor')throw Object.assign(Error('Advisor discussion is not tool execution.'),{code:'TARGET_MISMATCH'});
  const after=await store.readBounded(null,{signal,maxBytes:16*1024});await check();if(JSON.stringify(after)!==JSON.stringify(value))throw Object.assign(Error('Native execution changed during read.'),{code:'CENTER_READ_CHANGED'});
  return {context:value,receipt};
 }
 async readReadonly(projectId,operationId,{signal,maxBytes=128*1024}={}){
  if(typeof operationId!=='string'||!operationId||operationId.length>1024)throw new TypeError('Invalid native invocation identity.');
  const root=path.resolve(this.rootForProject(String(projectId))),file=this.file(projectId,operationId),relative=path.relative(root,file);
  if(relative.startsWith('..')||path.isAbsolute(relative))throw Error('Native invocation escaped its owner root.');
  const check=async()=>{let current=root;for(const part of ['',...relative.split(path.sep)]){if(part)current=path.join(current,part);try{if((await fs.lstat(current)).isSymbolicLink())throw Error('Linked native invocation is unavailable.');}catch(error){if(error.code!=='ENOENT')throw error;}}};
  await check();const value=await new AtomicJsonStore({filePath:file}).readBounded(null,{signal,maxBytes});await check();
  if(value&&(value.schemaVersion!==1||value.projectId!==String(projectId)||value.operationId!==operationId&&value.invocationId!==operationId))throw Error('Native invocation identity changed.');return value;
 }
 commandFile(projectId,commandId){return path.join(this.rootForProject(String(projectId)),"execution-commands",createHash("sha256").update(String(commandId)).digest("hex")+".json");}
 readCommand(projectId,commandId){return new AtomicJsonStore({filePath:this.commandFile(projectId,commandId)}).read(null);}
 updateCommand(projectId,commandId,update,options={}){return this.updateFile(this.commandFile(projectId,commandId),update,options);}
 update(projectId,operationId,update,options={}){return this.updateFile(this.file(projectId,operationId),update,options);}
 updateFile(file,update,{maxBytes,assertCurrent}={}){
  const prior=this.tails.get(file)||Promise.resolve();
  const result=prior.catch(()=>{}).then(async()=>{const store=new AtomicJsonStore({filePath:file}),saved=maxBytes?await store.readBounded(null,{maxBytes}):await store.read(null),next=await update(saved);assertCurrent?.();if(JSON.stringify(next)!==JSON.stringify(saved))await store.write(next,{assertCurrent});return next;}).finally(()=>{if(this.tails.get(file)===result)this.tails.delete(file);});this.tails.set(file,result);return result;
 }
 async list(projectId){
  const files=await fs.readdir(this.directory(projectId),{withFileTypes:true}).catch(error=>error.code==="ENOENT"?[]:Promise.reject(error)),records=[];
  for(const file of files)if(file.isFile()&&/^[0-9a-f]{64}\.json$/u.test(file.name))records.push(await new AtomicJsonStore({filePath:path.join(this.directory(projectId),file.name)}).read(null));
  return records.filter(Boolean).sort((a,b)=>String(a.acceptedAt).localeCompare(String(b.acceptedAt)));
 }
}
module.exports={NativeInvocationReceiptStore};
