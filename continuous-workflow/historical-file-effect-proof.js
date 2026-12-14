"use strict";
const {invariant}=require('../multi-project/errors');

// A content outcome is not a process owner. This projection never commits an
// unknown effect. It selects exact native evidence for the existing stop path.
function historicalFileEffectSubjects({state,requests}){
 const effects=state.fileEffects||[],parts=state.completedParts||[];
 invariant(effects.length<=10000&&parts.length<=1000&&requests.length<=1000,'CENTER_READ_LIMIT','Historical Managed evidence exceeds its bound.');
 const pending=effects.filter(effect=>['started','unknown'].includes(effect.state)),subjects=[],used=new Map();
 const ref=effect=>/^effect:([^:]+):([1-9][0-9]*):([1-9][0-9]*)$/u.exec(String(effect.effectId||''));
 const turn=request=>request.nativeEffect||request.nativeDispatch;
 const terminal=request=>request.requiresModel===true&&!request.lease&&['completed','error','stopped','paused'].includes(request.status)&&Number.isFinite(request.startedAt)&&Number.isFinite(request.finishedAt)&&turn(request)?.threadId&&turn(request)?.turnId;
 for(const effect of pending){
  const original=ref(effect),generation=Number(original?.[2]);
  invariant(effect.state==='unknown'&&original&&Number.isSafeInteger(generation)&&effect.stepId&&effect.target,'NATIVE_STOP_UNCONFIRMED','Current or unbound file effect still requires reconciliation.');
  // Same operation AND exact target: a later repair of another operation or
  // merely a terminal auditor is not coverage of this interrupted write.
  const continuations=effects.filter(next=>{const id=ref(next);return id&&id[1]===original[1]&&Number(id[2])>generation&&next.stepId===effect.stepId&&next.target===effect.target&&next.operation===effect.operation&&['committed','rejected'].includes(next.state);});
  let subject=null;
  for(const next of continuations){
   const nextGeneration=Number(ref(next)[2]),matching=parts.filter(part=>part.generation===nextGeneration&&part.partId===effect.stepId&&['LW:step-executor','LW:repair-executor'].includes(part.contractId)&&['step-executor','repair-executor'].includes(part.role)&&part.contextKey&&part.threadId&&part.turnId&&(!part.operationId||part.operationId===original[1]));
   if(!Number.isSafeInteger(nextGeneration)||matching.length!==1)continue;
   const part=matching[0];
   const completed=requests.filter(request=>terminal(request)&&request.status==='completed'&&turn(request).threadId===part.threadId&&turn(request).turnId===part.turnId);
   if(completed.length!==1)continue;
   const observedAt=Date.parse(effect.updatedAt),native=effect.nativeTurn;
   const failures=requests.filter(request=>terminal(request)&&['error','stopped'].includes(request.status)&&turn(request).threadId===part.threadId&&request.finishedAt<=completed[0].startedAt&&(native
    ?native.runId===state.runId&&native.operationId===original[1]&&native.generation===generation&&native.contextKey===part.contextKey&&native.threadId===part.threadId&&native.turnId===turn(request).turnId
    // Legacy has no turn pointer. Only one exact terminal native interval may
    // contain its saved started timestamp; ambiguity remains held.
    :Number.isFinite(observedAt)&&request.startedAt<=observedAt&&observedAt<=request.finishedAt));
   if(failures.length!==1)continue;
   const failed=failures[0],last=parts.filter(value=>value.threadId===part.threadId&&value.turnId).sort((a,b)=>b.generation-a.generation)[0];
   if(!last||last.generation<nextGeneration)continue;
   const key=JSON.stringify([part.threadId,turn(failed).turnId]),operation=JSON.stringify([original[1],generation]);
   invariant(!used.has(key)||used.get(key)===operation,'NATIVE_STOP_UNCONFIRMED','Historical native turn has ambiguous operation ownership.');used.set(key,operation);
   subject={effectId:effect.effectId,operationId:original[1],generation,stepId:effect.stepId,target:effect.target,continuationEffectId:next.effectId,contextKey:part.contextKey,role:part.role,threadId:part.threadId,failedTurnId:turn(failed).turnId,continuedTurnId:part.turnId,expectedTurnId:last.turnId,requestId:failed.requestId,continuedRequestId:completed[0].requestId,bindingSource:native?'native-turn':'unique-native-interval'};break;
  }
  // Explicit Close may end an interrupted operation without reconciling its
  // content. Only its exact saved native turn can then prove physical quiescence;
  // legacy timestamp inference still requires the continuation coverage above.
  const native=effect.nativeTurn,worker=state.workerContexts?.[native?.contextKey];
  if(!subject&&state.phase==='closed'&&continuations.length===0&&native&&
   native.runId===state.runId&&native.operationId===original[1]&&native.generation===generation&&generation<=state.dispatchGeneration&&
   native.contextKey&&native.threadId&&native.turnId&&worker?.contextId===native.threadId&&worker.lastPartId===effect.stepId&&['step-executor','repair-executor'].includes(worker.kind)&&
   !parts.some(part=>part.threadId===native.threadId&&part.generation>generation)){
   const failures=requests.filter(request=>terminal(request)&&['error','stopped','paused'].includes(request.status)&&turn(request).threadId===native.threadId&&turn(request).turnId===native.turnId&&(!request.nativeDispatch||request.nativeDispatch.threadId===native.threadId&&(!request.nativeDispatch.turnId||request.nativeDispatch.turnId===native.turnId)));
   if(failures.length===1){
    const key=JSON.stringify([native.threadId,native.turnId]),operation=JSON.stringify([original[1],generation]);
    invariant(!used.has(key)||used.get(key)===operation,'NATIVE_STOP_UNCONFIRMED','Historical native turn has ambiguous operation ownership.');used.set(key,operation);
    subject={effectId:effect.effectId,operationId:original[1],generation,stepId:effect.stepId,target:effect.target,contextKey:native.contextKey,role:worker.kind,threadId:native.threadId,failedTurnId:native.turnId,continuedTurnId:null,expectedTurnId:native.turnId,requestId:failures[0].requestId,bindingSource:'native-turn'};
   }
  }
  invariant(subject,'NATIVE_STOP_UNCONFIRMED','Historical file effect lacks exact native continuation coverage or closed original turn.');subjects.push(subject);
 }
 return subjects;
}
module.exports={historicalFileEffectSubjects};
