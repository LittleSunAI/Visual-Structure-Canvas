"use strict";
const {AsyncLocalStorage}=require("node:async_hooks"),{createHash}=require("node:crypto"),{physicalPath}=require("./model-source-permissions"),{invariant}=require("./errors");
// A durable command ACK points at a native invocation; no task payload is copied.
class NativeCommandExecutor{
 constructor({receipts,replay,fingerprintRequest=null}){Object.assign(this,{receipts,replay,fingerprintRequest});this.active=new Map();this.context=new AsyncLocalStorage();}
 execute(request){
  const assertCurrent=request.assertCurrent;
  if(assertCurrent!==undefined&&typeof assertCurrent!=='function')throw new TypeError('Native command guard must be a trusted synchronous callback.');
  assertCurrent?.();
  const {channel,envelope,runtime,args,invoke}=request,projectId=String(envelope.projectId),commandId=String(envelope.commandId||""),ownerId=String(envelope.target?.ownerId||""),sourceRoot=physicalPath(runtime.sourceRoot),fingerprint=this.fingerprintRequest?this.fingerprintRequest([channel,ownerId,args]):createHash("sha256").update(JSON.stringify([channel,ownerId,args])).digest("hex"),key=JSON.stringify([projectId,commandId]);
  invariant(commandId&&ownerId,"NATIVE_COMMAND_ID_REQUIRED","Native execution requires the original command binding.");const active=this.active.get(key);if(active){invariant(active.fingerprint===fingerprint,"ADMISSION_IDEMPOTENCY_CONFLICT","Repeated native command contains a different request.");return active.promise;}
  const promise=(async()=>{
   const saved=await this.receipts.readCommand(projectId,commandId);
   if(saved){invariant(saved.schemaVersion===1&&saved.projectId===projectId&&saved.commandId===commandId&&saved.ownerId===ownerId&&saved.sourceRoot===sourceRoot&&saved.fingerprint===fingerprint,"ADMISSION_IDEMPOTENCY_CONFLICT","Saved native command belongs to another request.");assertCurrent?.();if(saved.nativeRef)return this.replay(saved,request);if(saved.state==="rejected")throw Object.assign(Error(saved.error.message),{code:saved.error.code});invariant(saved.state==="acknowledged","NATIVE_COMMAND_UNCONFIRMED","Native command has no saved acceptance ACK; it was not repeated.");return this.replay(saved,request);}
   await this.receipts.updateCommand(projectId,commandId,value=>value||{schemaVersion:1,projectId,commandId,ownerId,sourceRoot,fingerprint,state:"prepared",nativeRef:null},{assertCurrent});
   let returned=false,invoked=false;
   try{assertCurrent?.();invoked=true;const result=await this.context.run({projectId,commandId,fingerprint,channel,action:String(args[0]?.type||""),claimed:false,assertCurrent},invoke);returned=true;await this.receipts.updateCommand(projectId,commandId,value=>({...value,state:"acknowledged"}));return result;}
   catch(error){if(!invoked)error.nativeDispatchNotStarted=true;await this.receipts.updateCommand(projectId,commandId,value=>({...value,state:returned?"acknowledged":value.nativeRef?"referenced":"rejected",error:{code:error.code||"NATIVE_COMMAND_FAILED",message:String(error.message)}}));throw error;}
  })().finally(()=>this.active.delete(key));this.active.set(key,{fingerprint,promise});return promise;
 }
}
module.exports={NativeCommandExecutor};
