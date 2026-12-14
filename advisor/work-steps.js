"use strict";
const crypto=require('node:crypto');
const fail=(code,message)=>Object.assign(Error(message),{code});
// Native owners retain stage state, receipts and queues. This service only
// addresses the next existing boundary; it never schedules another workflow.
class AdvisorWorkSteps{
 constructor(runtime){this.runtime=runtime;this.pending=new Map();}
 async draft(id){const draft=(await this.runtime.documents.get('assignments')).entries.find(e=>e.kind==='assistant-preparation'&&e.id===id&&e.state==='accepted');if(!draft||draft.accountGeneration!==this.runtime.accountGeneration())throw fail('ADVISOR_STEP_SOURCE_UNAVAILABLE','Нужна принятая работа текущего аккаунта.');return draft;}
 async retainReceipt(draft,result){
  // Some existing stage adapters retain the same native owner and return only
  // its ACK. A stage that returns a new full address keeps one current pointer
  // on the original assignment; native state/results remain with that owner.
  if(result.projectId===undefined)return;
  if(result.projectId!==draft.projectId||result.ownerType!==draft.toolId||typeof result.ownerId!=='string'||!result.ownerId||typeof result.nativeKind!=='string'||!result.nativeKind)throw fail('ADVISOR_STEP_RECEIPT_INVALID','Продолжение вернуло адрес другого проекта или инструмента.');
  const receipt=Object.fromEntries(['accepted','projectId','ownerType','nativeKind','ownerId','taskId','runId','jobId','queueJobId','operationId','workspaceId','sessionId'].filter(key=>result[key]!==undefined).map(key=>[key,result[key]]));
  await this.runtime.documents.store('assignments').update(null,document=>{
   const entry=document.entries.find(e=>e.id===draft.id&&e.kind==='assistant-preparation'&&e.state==='accepted');
   if(!entry||entry.draftRevision!==draft.draftRevision||entry.accountGeneration!==draft.accountGeneration)throw fail('ADVISOR_STEP_SOURCE_UNAVAILABLE','Исходное поручение изменилось до сохранения адреса продолжения.');
   entry.stageReceipt=receipt;return document;
  });
  this.runtime.publish();
 }
 async read(args,actor){const bridge=this.runtime.canvasBridge,ref=await bridge.resolve(args.draftRef,'draft',actor),draft=await this.draft(ref.value.id);if(draft.draftRevision!==ref.value.revision)throw fail('STALE_REVISION','Подготовка работы изменилась.');const adapter=bridge.launchAdapters[draft.toolId];if(!adapter?.readStep||!adapter.advanceStep)return {available:false,toolId:draft.toolId,reason:'Адресное продолжение этого владельца ещё не подключено. Общие паузы/остановки не заменяют переход этапа.'};const step=await adapter.readStep(draft);await bridge.assertFrame(ref.frame,actor);if(!step.available)return step;const id=step.commandId||'assistant-stage-'+crypto.createHash('sha256').update(JSON.stringify([draft.id,step])).digest('hex').slice(0,40);return {...step,stepRef:bridge.issue('work-step',{draftId:draft.id,draftRevision:draft.draftRevision,step:{...step,commandId:id}},ref.frame),humanAcceptance:false};}
 async change(args,actor){if(args.action==='read')return this.read(args,actor);const bridge=this.runtime.canvasBridge,ref=await bridge.resolve(args.stepRef,'work-step',actor),key=ref.value.step.commandId;if(this.pending.has(key))return this.pending.get(key);const operation=(async()=>{const draft=await this.draft(ref.value.draftId);if(draft.draftRevision!==ref.value.draftRevision)throw fail('STALE_REVISION','Подготовка работы изменилась.');const authority=await this.runtime.operatingPolicy.authorizeStep(draft,actor,bridge,ref.frame),adapter=bridge.launchAdapters[draft.toolId];if(!adapter?.advanceStep)throw fail('ADVISOR_STEP_UNAVAILABLE','Этот владелец не подтвердил продолжение.');let human=null;try{human=await bridge.requireHuman(actor);}catch(error){if(error.code!=='ADVISOR_HUMAN_SOURCE_REQUIRED')throw error;}const humanInstruction=human&&human.id!==draft.sourceInputId?{inputId:human.id,text:human.text}:null;const result=await adapter.advanceStep(draft,ref.value.step,{assertCurrent:authority.assertCurrent,humanInstruction});if(result?.accepted!==true)throw fail('ADVISOR_STEP_UNCONFIRMED','Приём продолжения не подтверждён; повторять его вслепую нельзя.');await this.retainReceipt(draft,result);return {...result,humanAcceptance:false};})();this.pending.set(key,operation);try{return await operation;}finally{if(this.pending.get(key)===operation)this.pending.delete(key);}}
}
module.exports={AdvisorWorkSteps};

