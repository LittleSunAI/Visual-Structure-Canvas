'use strict';

const {invariant}=require('../multi-project/errors');
const {phaseTurnBinding}=require('./phase-turn-proof');
const KINDS=new Set(['TRANSITION_TECHNICAL','TECHNICAL_STARTUP','IDEA_READINESS','TECHNICAL_READINESS','IDEA_WORK','TECHNICAL_WORK','FOUNDATION_START']);
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function conversationNotDispatched(node){return ['IDEA_READINESS','TECHNICAL_READINESS','IDEA_WORK','TECHNICAL_WORK','FOUNDATION_START'].includes(node.operation_kind)&&node.native_dispatch_prepared===false&&!node.native_execution_checkpoint&&!node.queue_invocation?.dispatchPrepared&&['PREPARING','PAUSED','RUNNING'].includes(node.status);}
function unknown(message,node=null){return Object.assign(Error(message),{code:'NATIVE_STOP_UNCONFIRMED',nativeEffectUnknown:true,nativeThreadId:node?.thread_id||null,nativeTurnId:node?.native_execution_checkpoint?.reference?.turnId||null});}

// A bounded view of existing native records, not a task registry. There are at
// most two phase nodes: the transition and its explicitly published startup.
// No listing/history scan, inference from timestamps, recovery or writes.
async function readPhaseCycleReadonly({store,workspaceId,operationId,signal=null}){
 const projectId=store.projectId,storeRoot=store.paths.root,projectStoreRoot=store.paths.projectStore,cachedLayout=JSON.stringify(store.paths.layout),hasCachedLayout=store.paths.layout!==null;
 const read=async()=>{
  const workspace=await store.readWorkspaceMetadataReadonly(workspaceId,{signal,maxBytes:256*1024}),root=await store.readOperationReadonly(workspaceId,operationId,{signal,maxBytes:4*1024*1024});
  invariant(root&&KINDS.has(root.operation_kind)&&root.project_id===projectId&&root.idea_workspace_id===workspaceId&&root.operation_id===operationId&&!root.phase_parent,'TARGET_MISMATCH','Exact native phase root is required.');
  invariant(workspace?.documentRoot&&(!hasCachedLayout||workspace.documentRoot===store.paths.workspace(workspaceId).root),'TARGET_MISMATCH','Native phase document mapping changed.');
  let child=null;
  if(root.phase_startup){
   invariant(root.operation_kind==='TRANSITION_TECHNICAL'&&typeof root.phase_startup.operationId==='string','TARGET_MISMATCH','Only a native transition may own its exact startup.');
   const linked=await store.readPhaseStartupBindingReadonly(workspaceId,root.operation_id,root.phase_startup.operationId,{signal});
   invariant(same(root,linked.parent),'CENTER_READ_CHANGED','Phase parent changed during cycle read.');child=linked.child;
  }
  const technical=root.technical_workspace_id?await store.readTechnicalMetadataReadonly(workspaceId,root.technical_workspace_id,{signal}):null;
  invariant(!root.technical_workspace_id||technical?.documentRoot&&(!hasCachedLayout||technical.documentRoot===store.paths.technical(workspaceId,root.technical_workspace_id).root),'TARGET_MISMATCH','Native phase technical mapping changed.');
  return{workspace,root,child,technical};
 };
 const captured=await read();
 invariant(projectId===store.projectId&&storeRoot===store.paths.root&&projectStoreRoot===store.paths.projectStore&&cachedLayout===JSON.stringify(store.paths.layout)&&same(captured,await read()),'CENTER_READ_CHANGED','Native phase cycle changed during observation.');
 const needsStartup=captured.root.operation_kind==='TRANSITION_TECHNICAL',nodes=[captured.root,...(captured.child?[captured.child]:[])];
 return{...captured,projectId,storeRoot,projectStoreRoot,documentRoot:captured.workspace.documentRoot,technicalDocumentRoot:captured.technical?.documentRoot||null,
  needsStartup,documentsCommitted:captured.root.status==='COMMITTED',completed:nodes.every(node=>node.status==='COMMITTED')&&(!needsStartup||Boolean(captured.child))};
}

async function inspectPhaseCycle({store,workspaceId,operationId,projectPath,chatService,signal=null,stop=false}){
 const request={store,workspaceId,operationId,signal},before=await readPhaseCycleReadonly(request),nodes=[before.root,...(before.child?[before.child]:[])],proofs=[];
 for(const node of nodes){
  const checkpoint=node.native_execution_checkpoint?.reference;
  if(!checkpoint){
   if(!conversationNotDispatched(node)&&(node.thread_id||!['PREPARING','PAUSED'].includes(node.status)||node.queue_invocation?.nativeStartAcknowledged))throw unknown('Native phase cycle has no exact stopped-turn checkpoint.',node);
   proofs.push({operationId:node.operation_id,notStarted:true});continue;
  }
  if(checkpoint.threadId!==node.thread_id||!checkpoint.turnId||typeof chatService?.confirmIdeaArchitectPhaseStopped!=='function')throw unknown('Exact phase process proof is unavailable.',node);
  const binding=phaseTurnBinding({store,workspaceId,operation:node,projectPath,conversation:node.operation_kind!=='TRANSITION_TECHNICAL'});
  let proof;
  try{proof=await chatService.confirmIdeaArchitectPhaseStopped({projectRoot:projectPath,nativePhaseOwner:binding.nativePhaseOwner,checkpoint:{threadId:checkpoint.threadId,turnId:checkpoint.turnId},validateReceipt:binding.validateNativePhaseBinding,stop,...(node.status==='COMMITTED'?{expectedStatus:'completed'}:{})});}
  catch(error){throw Object.assign(error,{nativeEffectUnknown:true,nativeThreadId:node.thread_id,nativeTurnId:checkpoint.turnId});}
  if(proof?.effectStopped!==true||proof.effectActive!==false||proof.unknown!==false||node.status==='COMMITTED'&&proof.nativeStatus!=='completed')throw unknown('Native phase cycle still has unconfirmed processes.',node);
  proofs.push({operationId:node.operation_id,threadId:checkpoint.threadId,turnId:checkpoint.turnId,nativeStatus:proof.nativeStatus});
 }
 const after=await readPhaseCycleReadonly(request);if(!same(before,after))throw unknown('Phase cycle changed during physical proof.',before.root);
 // An absent startup after document publication is incomplete, never terminal.
 return{cycle:before,effectStopped:true,effectActive:false,unknown:false,completed:before.completed,resumeSafe:!before.completed,proofs};
}
module.exports={readPhaseCycleReadonly,inspectPhaseCycle,conversationNotDispatched,readinessNotDispatched:conversationNotDispatched};
