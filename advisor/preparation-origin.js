'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const fail=(code,message)=>Object.assign(Error(message),{code});
const receiptKeys=['projectId','ownerType','nativeKind','ownerId','taskId','runId','jobId','operationId','workspaceId','sessionId'];
const acceptedReceipt=entry=>{const r=entry?.receipt;return Boolean(r?.projectId===entry.projectId&&(r.accepted===true&&(r.ownerId||r.taskId||r.jobId)||r.launched===true&&r.taskId&&r.runId));};
const identity=entry=>({id:entry.id,projectId:entry.projectId,draftRevision:entry.draftRevision,state:entry.state,fingerprint:entry.fingerprint,sourceInputId:entry.sourceInputId,accountGeneration:entry.accountGeneration,continuationOf:entry.continuationOf||null,workItemId:entry.workItemId||null,receipt:Object.fromEntries(receiptKeys.filter(k=>entry.receipt?.[k]!==undefined).map(k=>[k,entry.receipt[k]]))});

async function resolveOrigin(runtime,args,actor,bridge,operation){
 if(Boolean(args.sourceInputRef)===Boolean(args.continuationRef))throw fail('ADVISOR_PREPARATION_SOURCE_REQUIRED','Нужна текущая реплика человека либо ссылка на уже принятое поручение.');
 if(args.sourceInputRef){
  const source=await bridge.resolve(args.sourceInputRef,'human-input',actor);await bridge.requireCurrentHumanSource(source,actor);
  return {source,assertCurrent:bridge.commitGuard(source.frame,actor),fields:{}};
 }
 const reference=await bridge.resolve(args.continuationRef,'draft',actor),entries=(await runtime.documents.get('assignments')).entries,parent=entries.find(e=>e.id===reference.value.id),expected=parent&&identity(parent);
 if(!parent||parent.kind!=='assistant-preparation'||parent.state!=='accepted'||parent.draftRevision!==reference.value.revision||parent.accountGeneration!==runtime.accountGeneration()||parent.projectId!==operation.value.projectId||!acceptedReceipt(parent))throw fail('ADVISOR_CONTINUATION_SOURCE_INVALID','Продолжение относится только к точному принятому поручению этого проекта и аккаунта.');
 const original=(await runtime.textInputsStore.get()).entries.find(e=>e.id===parent.sourceInputId);
 if(original?.origin!=='human')throw fail('ADVISOR_HUMAN_SOURCE_REQUIRED','Исходное поручение не подтверждено человеком; событие не создаёт новое задание.');
 // This check reads existing provenance/permission only. No preparation or
 // native owner has been invoked, so rejection cannot mean a lost launch ACK.
 let authority;try{authority=await runtime.operatingPolicy.authorizeLaunch({...parent,toolId:operation.value.toolId},actor,bridge,operation.frame);}catch(error){error.nativeDispatchNotStarted=true;throw error;}
 const frameGuard=bridge.commitGuard(reference.frame,actor);
 const assertCurrent=()=>{
  frameGuard();authority.assertCurrent();
  const current=runtime.documents.store('assignments').value?.entries.find(e=>e.id===parent.id);
  if(!current||!same(identity(current),expected)||!acceptedReceipt(current))throw fail('ADVISOR_CONTINUATION_SOURCE_INVALID','Исходное поручение изменилось до подготовки следующего инструмента.');
 };
 assertCurrent();
 return {source:{value:{id:authority.kind==='human'?authority.inputId:parent.sourceInputId}},parent,assertCurrent,fields:{continuationOf:parent.id,preparationAuthority:{kind:authority.kind,...(authority.policyId?{policyId:authority.policyId,policyRevision:authority.policyRevision}:{}),requestedByInputId:actor.inputId||null}}};
}
module.exports={resolveOrigin};
