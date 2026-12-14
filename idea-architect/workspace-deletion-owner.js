"use strict";
const path=require('node:path');
const terminal=new Set(['completed','cancelled','error']);
const samePath=(a,b)=>typeof a==='string'&&typeof b==='string'&&path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase();
async function stopWorkspaceOwned({service,queue,coordinator,adapters,projectPath,store,workspaceId,timeoutMs=20000}){
 const receipts=[],deadline=Date.now()+timeoutMs,chat=service.chatService;
 const jobs=()=>queue.snapshot({includeControlReceipts:false}).jobs.filter(job=>job.projectId===store.projectId&&job.ownerType==='idea-architect'&&job.nativeRef?.workspaceId===workspaceId);
 let timer;const expired=new Promise(resolve=>{timer=setTimeout(()=>resolve({stopped:false,receipts,reason:'Остановка идеи ещё не получила все native подтверждения.'}),timeoutMs);});
 const work=(async()=>{
  while(Date.now()<deadline){
   for(const job of jobs())if(!terminal.has(job.state)){
    const target={jobId:job.jobId,projectId:job.projectId,ownerType:job.ownerType,ownerId:job.ownerId,attempt:job.attempt,nativeRef:job.nativeRef};
    await coordinator.cancel(job.jobId,{target});
   }
   const foundation=service.foundationLaunchService?.activeLaunches?.get(workspaceId);
   if(foundation){if(foundation.projectId!==store.projectId||foundation.storeRoot!==store.paths.root)throw Object.assign(Error('Владелец основания не совпадает.'),{code:'TARGET_MISMATCH'});await service.foundationLaunchService.stop({workspaceId,requestId:foundation.requestId});}
   await chat.stopIdeaArchitectOperation?.({workspaceId,projectPath});
   const scope=chat.ideaArchitectScope;
   if(scope?.workspaceId===workspaceId&&samePath(scope.projectPath,projectPath)&&chat.active?.()?.stream?.active)await chat.stopActiveTurn({kind:'idea-architect',workspaceId,stage:scope.stage,technicalWorkspaceId:scope.technicalWorkspaceId||null,threadId:scope.threadId||null});
   const remaining=jobs(),callbacks=[...(service.localStageCallbacks||[])].filter(frame=>frame.active&&frame.ownerId===workspaceId&&frame.store===store&&frame.storeRoot===store.paths.root);
   if(!callbacks.length&&remaining.every(job=>terminal.has(job.state)&&!coordinator.active.has(job.jobId)&&!job.resourceLease)){
    for(const job of remaining){const proof=await adapters.reconcile(job);if(proof?.terminal!==true||proof.effectStopped!==true)return {stopped:false,receipts,reason:'Остались неподтверждённые процессы идеи.'};receipts.push({jobId:job.jobId,ownerId:job.ownerId,attempt:job.attempt,state:job.state,terminal:true,effectStopped:true});}
    // Persisted orphaned RUNNING records cannot be mistaken for an idle idea.
    let cursor=null;do{const page=await store.listOperationsReadonly(workspaceId,{afterId:cursor,limit:30});if(!page.coverage.complete)return {stopped:false,receipts,reason:'История операций идеи прочитана не полностью.'};
     for(const operation of page.records)if(['PREPARING','RUNNING','COMMITTING'].includes(operation.status)&&!remaining.some(job=>job.nativeRef?.operationId===operation.operation_id)){
      if(operation.operation_kind==='PLAN_CHAIN')return {stopped:false,receipts,reason:'План без подтверждённого владельца очереди требует сверки остановки.'};
      const proof=await require('./phase-cycle-proof').inspectPhaseCycle({store,workspaceId,operationId:operation.operation_id,projectPath,chatService:chat,stop:true});if(proof.effectStopped!==true)return {stopped:false,receipts};receipts.push({operationId:operation.operation_id,effectStopped:true,proofs:proof.proofs});
     }cursor=page.nextCursor;}while(cursor);
    return {stopped:true,receipts};
   }
   await new Promise(resolve=>setTimeout(resolve,100));
  }
  return {stopped:false,receipts,reason:'Идея ещё завершает остановку.'};
 })().catch(error=>({stopped:false,receipts,reason:String(error.message||error),code:error.code}));
 try{return await Promise.race([work,expired]);}finally{clearTimeout(timer);}
}
module.exports={stopWorkspaceOwned};
