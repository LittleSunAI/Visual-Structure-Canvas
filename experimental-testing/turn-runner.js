"use strict";
const {createHash}=require("node:crypto"),{reconcileNativeTurn}=require("../multi-project/native-turn-recovery"),{physicalPath}=require("../multi-project/model-source-permissions"),{invariant}=require("../multi-project/errors");
const unknown=(saved,reason)=>Object.assign(Error("Исход прежнего хода полигона ещё не подтверждён. Новый запрос не отправлен."),{code:"TESTING_TURN_UNCONFIRMED",nativeEffectUnknown:true,nativeThreadId:saved?.threadId||null,nativeTurnId:saved?.turnId||null,reason});
const experimentalNativeTurnId=(request,kind)=>String(request[{probe:"runId",analysis:"analysisId",changes:"changeId",advisor:"messageId"}[kind]]||"");

class ExperimentalTurnRunner{
 constructor({store,readCheckpoint,admission,inspectProcesses=null}){Object.assign(this,{store,readCheckpoint,admission,inspectProcesses});this.active=new Map();}
 run(request,kind,send){
  const taskId=String(request.task?.taskId||request.taskId||""),nativeId=experimentalNativeTurnId(request,kind),identity={projectId:String(request.projectId),taskId,kind,nativeId,sourceRoot:physicalPath(request.sourceRoot)};
  invariant(taskId&&nativeId,"TESTING_TURN_ID_REQUIRED","Polygon turn requires its saved native assignment ID.");
  const digest=createHash("sha256").update(JSON.stringify([taskId,kind,nativeId])).digest("hex"),file=`MODEL-DISPATCH-${digest}.json`,key=JSON.stringify([identity.projectId,digest]),active=this.active.get(key);
  if(active){invariant(JSON.stringify(active.identity)===JSON.stringify(identity),"TARGET_MISMATCH","Active polygon turn belongs to another source binding.");return active.promise;}
  const scope={identity,promise:null,threadId:null,inspect:null};const promise=this.execute(request,identity,file,send,scope).finally(()=>this.active.delete(key));scope.promise=promise;this.active.set(key,scope);return promise;
 }
 async proveProcesses(identity,file,saved,{stop=true}={}){
  if(typeof this.inspectProcesses!=='function')return null;
  if(!saved)return {effectStopped:true,effectActive:false,notStarted:true};
  invariant(saved.schemaVersion===1&&Object.entries(identity).every(([key,value])=>saved[key]===value),'NATIVE_STOP_UNCONFIRMED','Native testing process assignment differs from its saved scope.');
  if(saved.state==='selected'&&!saved.turnId)return {effectStopped:true,effectActive:false,notStarted:true};
  invariant(saved.threadId&&saved.turnId,'NATIVE_STOP_UNCONFIRMED','Native testing dispatch has no exact process checkpoint.');
  const validateReceipt=async()=>{
   const current=await this.store.readTaskJson(identity.projectId,identity.taskId,file,null);
   invariant(current?.schemaVersion===1&&Object.entries(identity).every(([key,value])=>current[key]===value)&&current.dispatchCommandId===saved.dispatchCommandId&&current.threadId===saved.threadId&&current.turnId===saved.turnId,'NATIVE_STOP_UNCONFIRMED','Native testing process binding changed.');
  };
  try{await validateReceipt();const proof=await this.inspectProcesses({...identity,checkpoint:saved,stop,validateReceipt});
   invariant(proof?.effectStopped&&!proof.effectActive&&!proof.unknown,'NATIVE_STOP_UNCONFIRMED','Native testing descendants are active or unknown.');return proof;
  }catch(error){Object.assign(error,{nativeEffectUnknown:true,nativeThreadId:saved.threadId,nativeTurnId:saved.turnId});throw error;}
 }
 async stopThread(threadId,request=null){
  const scopes=[...this.active.values()].filter(value=>value.threadId===threadId);
  if(!scopes.length&&request){
   const taskId=String(request.taskId||''),kind=request.kind,nativeId=experimentalNativeTurnId(request,kind),identity={projectId:String(request.projectId),taskId,kind,nativeId,sourceRoot:physicalPath(request.sourceRoot)};
   invariant(taskId&&nativeId,'NATIVE_STOP_UNCONFIRMED','Native testing stop requires its original assignment.');
   const file='MODEL-DISPATCH-'+createHash('sha256').update(JSON.stringify([taskId,kind,nativeId])).digest('hex')+'.json',saved=await this.store.readTaskJson(identity.projectId,taskId,file,null);
   invariant(saved?.threadId===threadId,'NATIVE_STOP_UNCONFIRMED','Native testing thread differs from its saved assignment.');return this.proveProcesses(identity,file,saved);
  }
  invariant(scopes.length===1&&typeof scopes[0].inspect==='function','NATIVE_STOP_UNCONFIRMED','Native testing thread is not uniquely bound to its dispatch.');
  return scopes[0].inspect();
 }
 async observe({projectId,sourceRoot,taskId,kind,nativeId}){
  const digest=createHash("sha256").update(JSON.stringify([taskId,kind,nativeId])).digest("hex"),file=`MODEL-DISPATCH-${digest}.json`,saved=await this.store.readTaskJson(projectId,taskId,file,null);
  if(this.active.has(JSON.stringify([String(projectId),digest])))return {effectStopped:false,effectActive:true};
  if(!saved)return {effectStopped:false,effectActive:false};
  invariant(saved.schemaVersion===1&&saved.projectId===projectId&&saved.taskId===taskId&&saved.kind===kind&&saved.nativeId===nativeId&&saved.sourceRoot===physicalPath(sourceRoot),"TARGET_MISMATCH","Observed polygon turn belongs to another assignment.");
  let observation;
  try{observation=await reconcileNativeTurn({saved,readCheckpoint:this.readCheckpoint,write:value=>this.store.writeTaskJson(projectId,taskId,file,value),unknown,findDispatch:commandId=>this.findDispatch({projectId,taskId},commandId)});}
  catch(error){if(error.code!=="TESTING_TURN_UNCONFIRMED")throw error;return {effectStopped:false,effectActive:false};}
  try{await this.proveProcesses({projectId,taskId,kind,nativeId,sourceRoot:physicalPath(sourceRoot)},file,observation.saved);}catch(error){if(error.code==='NATIVE_STOP_UNCONFIRMED')return {effectStopped:false,effectActive:false,unknown:true};throw error;}
  if(observation.saved.state==="selected"){
   const matches=this.admission.snapshot().requests.filter(request=>request.projectId===projectId&&request.ownerType==="experimental-testing-turn"&&request.ownerId===taskId&&request.idempotencyKey===observation.saved.dispatchCommandId&&request.status==="unconfirmed");
   for(const request of matches)await this.admission.release(request.lease.leaseId,{outcome:"stopped",evidence:{nativeNotDispatched:true,projectId,ownerType:"experimental-testing-turn",ownerId:taskId,commandId:observation.saved.dispatchCommandId,threadId:observation.saved.threadId}});
  }
  if(observation.saved?.nativeTerminalConfirmed||observation.saved?.state==="completed"&&observation.saved.turn)await this.admission.reconcileNativeTurn({threadId:observation.saved.threadId,turnId:observation.saved.turnId,status:observation.saved.state,projectId,ownerType:"experimental-testing-turn",ownerId:taskId,commandId:observation.saved.dispatchCommandId});
  return {effectStopped:["completed","interrupted","failed","selected"].includes(observation.saved.state),effectActive:false,resumeSafe:["completed","interrupted","failed","selected"].includes(observation.saved.state),dispatchCommandId:observation.saved.dispatchCommandId,threadId:observation.saved.threadId,turnId:observation.saved.turnId,state:observation.saved.state};
 }
 findDispatch(identity,commandId){
  const matches=this.admission.snapshot().requests.filter(value=>value.projectId===identity.projectId&&value.ownerType==="experimental-testing-turn"&&value.ownerId===identity.taskId&&value.idempotencyKey===commandId);if(matches.length!==1)return null;
  const values=[matches[0].nativeDispatch,matches[0].nativeEffect].filter(value=>value?.threadId&&value.turnId),first=values[0];return first&&values.every(value=>value.threadId===first.threadId&&value.turnId===first.turnId)?first:null;
 }
 async execute(request,identity,file,send,scope){
  const read=()=>this.store.readTaskJson(identity.projectId,identity.taskId,file,null),write=value=>this.store.writeTaskJson(identity.projectId,identity.taskId,file,{schemaVersion:1,...identity,...value});let saved=await read();
  if(saved)invariant(saved.schemaVersion===1&&Object.entries(identity).every(([key,value])=>saved[key]===value),"TARGET_MISMATCH","Saved polygon turn belongs to another native assignment.");
  const recovered=await reconcileNativeTurn({saved,readCheckpoint:this.readCheckpoint,write,unknown,findDispatch:commandId=>this.findDispatch(identity,commandId)});saved=recovered.saved;
  await this.proveProcesses(identity,file,saved);
  if(saved?.nativeTerminalConfirmed||saved?.state==="completed"&&saved.turn)await this.admission.reconcileNativeTurn({threadId:saved.threadId,turnId:saved.turnId,status:saved.state,projectId:identity.projectId,ownerType:"experimental-testing-turn",ownerId:identity.taskId,commandId:saved.dispatchCommandId});
  if(recovered.turn)return recovered.turn;
  const dispatchAttempt=Number(saved?.dispatchAttempt||1)+(["interrupted","failed"].includes(saved?.state)?1:0),dispatchCommandId=`experimental-turn:${JSON.stringify([identity.taskId,identity.kind,identity.nativeId,dispatchAttempt])}`;
  let threadId=saved?.threadId||request.threadId||null,turnId=null,acknowledged=false;
  const state=extra=>({...identity,dispatchAttempt,dispatchCommandId,threadId,turnId,...extra});
  scope.threadId=threadId;scope.inspect=async()=>this.proveProcesses(identity,file,await read());
  const started=async id=>{acknowledged=true;turnId=id;await write(state({state:"running"}));};
  let nativeResultAccepted=false;
  const saveResult=async result=>{
   invariant(result?.threadId===threadId&&result.turnId===turnId,'NATIVE_STOP_UNCONFIRMED','Native testing response differs from its acknowledged turn.');
   if(nativeResultAccepted)return;
   const current=await read();invariant(current&&Object.entries(identity).every(([key,value])=>current[key]===value)&&current.dispatchCommandId===dispatchCommandId&&current.threadId===threadId&&current.turnId===turnId,'NATIVE_STOP_UNCONFIRMED','Native testing assignment changed before saving its response.');
   if(current?.state!=='completed'||!current.turn){
    const compact={threadId:result.threadId,turnId:result.turnId,response:result.response??"",messages:result.messages||[],structuredOutput:result.structuredOutput||null,modelId:result.modelId||null,reasoningEffort:result.reasoningEffort||null,usage:result.usage||null,instructionDelivery:result.instructionDelivery||null,staticInstructionHash:result.staticInstructionHash||null};
    await write(state({state:"completed",turn:compact,completedAt:new Date().toISOString()}));
   }
   await this.proveProcesses(identity,file,await read());nativeResultAccepted=true;
  };
  try{
   const result=await send({onNativeResult:saveResult,beforeInterrupt:()=>scope.inspect(),dispatchCommandId,threadId,isolateThread:!threadId,requireExistingThread:Boolean(threadId),...(recovered.continuing?{text:"Продолжай прежнее поручение в этом чате. Учти уже выполненные действия и текущие файлы; закончи оставшееся и верни результат.",attachments:[]}:{}),
    onThreadSelected:async id=>{threadId=id;scope.threadId=id;await write(state({state:"selected"}));await request.onStarted?.({threadId});},
    onStarting:async()=>{await write(state({state:"starting"}));},onDispatchAcknowledged:started,
    onStarted:async id=>{if(!acknowledged)await started(id);await request.onStarted?.({threadId,turnId:id});return true;}
   });
   await saveResult(result);return result;
  }catch(error){
   const completed=await read().catch(()=>null);
   if(completed?.state==='completed'&&completed.turn&&completed.threadId===threadId&&completed.turnId===turnId){Object.assign(error,{nativeEffectUnknown:true,nativeThreadId:threadId,nativeTurnId:turnId});throw error;}
   const uncertain=error.nativeEffectUnknown===true||acknowledged&&error.nativeTerminalConfirmed!==true,terminal=error.nativeTerminalConfirmed===true,status=uncertain?"unconfirmed":terminal?(error.code==="turn_interrupted"?"interrupted":"failed"):"selected";
   if(uncertain)Object.assign(error,{nativeEffectUnknown:true,nativeThreadId:threadId,nativeTurnId:turnId});
   try{await write(state({state:status,error:{code:error.code||"TESTING_TURN_FAILED",message:String(error.message)}}));}catch(writeError){if(acknowledged)Object.assign(writeError,{nativeEffectUnknown:true,nativeThreadId:threadId,nativeTurnId:turnId});throw writeError;}throw error;
  }
 }
}
module.exports={ExperimentalTurnRunner,experimentalNativeTurnId};
