'use strict';

// Foundation's existing transaction, frozen materials and receipt remain the
// authority. Only its model turn is handed to the existing native phase queue.
const fs=require('node:fs/promises'),path=require('node:path');
const {isDeepStrictEqual:same}=require('node:util');
const {hash}=require('./assistant-work');
const {invariant}=require('../multi-project/errors');
const {readJson}=require('./atomic-store');
const {phaseTurnBinding}=require('./phase-turn-proof');
const results=require('./work-result');
const {safeId}=require('./paths');

function assertReceipt(operation,receipt){
 invariant(operation?.operation_kind==='FOUNDATION_START'&&operation.stage==='IDEA'&&operation.source_revision===0&&operation.foundation_start?.requestId===receipt?.request_id&&operation.foundation_start.launchId===receipt.launch_id&&operation.transaction_id===receipt.transaction_id&&operation.operation_id===receipt.queued_operation_id,'NATIVE_STOP_UNCONFIRMED','Queued Foundation receipt does not identify its native transaction.');
 const f=operation.foundation_start;safeId(f.launchId);safeId(f.requestId);
 return f;
}
function assertPrepared(operation,{transactionId,creation,settings,text}){
 const request={text,stage:'IDEA',autonomyMode:settings.autonomyMode,accessMode:settings.accessMode,selectedProfile:settings.selectedProfile,promptHash:settings.promptHash};
 invariant(operation?.operation_kind==='FOUNDATION_START'&&operation.stage==='IDEA'&&operation.source_revision===0&&operation.transaction_id===transactionId&&same(operation.assistant_creation,creation)&&same(operation.assistant_settings,settings)&&same(operation.assistant_request,request)&&operation.assistant_request_hash===hash(request)&&operation.foundation_start?.foundationRevision===settings.sourceRevision&&operation.foundation_start_hash===hash(operation.foundation_start),'ADVISOR_IDEA_ACCEPTANCE_CONFLICT','Native Foundation differs from the prepared request.');
}
async function prepare(service,{store,operationId,transactionId,creation,settings,text,assertCurrent}){
 const workspaceId=settings.workspaceId,native=service.foundationLaunchService;
 const old=await store.readOperationReadonly(workspaceId,operationId,{maxBytes:4*1024*1024});
 if(old){assertPrepared(old,{transactionId,creation,settings,text});return old;}
 const assertBasis=async()=>{
  assertCurrent();invariant(same(settings,await require('./assistant-work').snapshot(service,store,workspaceId,settings.selectedProfile)),'STALE_REVISION','Foundation changed before preparation.');assertCurrent();
 };
 await assertBasis();
 const result=await native.launch({workspaceId,expectedFoundationRevision:settings.sourceRevision,requestId:operationId},{assertCurrent,assertBasis,assistantCreation:creation,selectedProfile:settings.selectedProfile,settingsSnapshot:settings,requestText:text,transactionId,
  onPrepared:async({transaction,snapshot,developerInstructions,launchId,requestId,autonomyMode,accessMode})=>{
   assertCurrent();
   const request={text,stage:'IDEA',autonomyMode,accessMode,selectedProfile:settings.selectedProfile,promptHash:settings.promptHash};
   const foundation={requestId,launchId,foundationRevision:settings.sourceRevision,developerInstructions,snapshotHash:hash(snapshot.snapshot),preparedAttachments:snapshot.preparedAttachments.map(({inlineText,inlineTextTruncated,...attachment})=>attachment),materialRecords:snapshot.snapshot.materials.map(({id,name,kind,size})=>({id,name,kind,size}))};
   invariant(Buffer.byteLength(JSON.stringify(foundation))<=1024*1024,'CENTER_READ_LIMIT','Prepared Foundation exceeds its native record limit.');
   // Publish the receipt link before the root. A crash in between is unknown,
   // never a licence for view/recovery code to discard this transaction.
   await native.writeReceipt(workspaceId,requestId,{queued_operation_id:operationId});assertCurrent();
   return store.recordOperation(workspaceId,{operation_id:operationId,operation_kind:'FOUNDATION_START',stage:'IDEA',technical_workspace_id:null,source_revision:0,transaction_id:transaction.transaction_id,thread_id:null,status:'PREPARING',native_dispatch_prepared:false,current_step:'FOUNDATION_START',assistant_creation:creation,assistant_settings:settings,assistant_request:request,assistant_request_hash:hash(request),foundation_start:foundation,foundation_start_hash:hash(foundation)},null,{assertCurrent});
  }
 });
 assertPrepared(result.operation,{transactionId,creation,settings,text});return result.operation;
}

async function resume(service,{workspaceId,operationId}){
 const projectPath=service.projectRoot(),store=service.store(projectPath),native=service.foundationLaunchService;
 let operation=await store.getOperation(workspaceId,operationId);
 invariant(operation?.operation_kind==='FOUNDATION_START'&&operation.assistant_request_hash===hash(operation.assistant_request)&&operation.foundation_start_hash===hash(operation.foundation_start),'NATIVE_STOP_UNCONFIRMED','Native Foundation preparation is unavailable.');
 const f=operation.foundation_start,request=operation.assistant_request;
 let receipt=await readJson(native.receiptPath(workspaceId,f.requestId),null);assertReceipt(operation,receipt);
 invariant(!['FAILED','CANCELLED'].includes(receipt.status),'PHASE_CANCELLED','This Foundation start is no longer executable.');
 const workspace=await store.getWorkspace(workspaceId),foundation=workspace.foundation;
 invariant(foundation?.status==='STARTING'&&foundation.active_launch_id===f.launchId||receipt.status==='COMMITTED'&&foundation?.completed_launch_id===f.launchId,'TARGET_MISMATCH','Another Foundation owns this workspace.');
 const snapshotFile=await fs.open(path.join(store.paths.workspace(workspaceId).foundationSnapshots,f.launchId,'FOUNDATION_SNAPSHOT.json'),'r');let frozen;
 try{frozen=JSON.parse((await require('../multi-project/bounded-file-read').readBoundedBuffer(snapshotFile,{maxBytes:2*1024*1024})).toString('utf8'));}finally{await snapshotFile.close();}
 invariant(frozen&&hash(frozen)===f.snapshotHash,'STALE_REVISION','Frozen Foundation input changed.');
 let journal=await store.committedMessage(workspaceId,operationId),state=null;
 if(operation.status==='COMMITTED')return {committed:true,operation};
 invariant(['PREPARING','RUNNING','PAUSED','COMMITTING'].includes(operation.status),'PHASE_CANCELLED','Foundation operation cannot continue.');
 const transaction=journal?null:await store.getTransaction(workspaceId,operation.transaction_id);
 invariant(journal||transaction,'NATIVE_STOP_UNCONFIRMED','Native Foundation transaction is missing.');
 operation=await store.recordOperation(workspaceId,{operation_id:operationId,status:'RUNNING',last_error:null});
 const frame={projectRoot:projectPath,store,projectId:store.projectId,storeRoot:store.paths.root,ownerId:operationId,active:true,modelWaits:0};
 service.localStageCallbacks ||=new Set();service.localStageCallbacks.add(frame);service.localActivityChanged(frame);
 try{
  await results.assertWorkRetrySafe({store,workspaceId,operation,projectPath,chatService:service.chatService});
  if(operation.work_result)state=await results.readCompletedWorkResult({store,workspaceId,operation,projectPath,chatService:service.chatService});
  if(!state){
   const attachments=[],frozenRoot=path.join(store.paths.workspace(workspaceId).foundationSnapshots,f.launchId);
   for(const attachment of f.preparedAttachments){
    const material=frozen.materials.find(row=>row.id===attachment.id&&row.status==='COPIED');
    invariant(material&&path.basename(material.path)===material.path&&path.resolve(attachment.stagedPath)===path.join(frozenRoot,material.path),'TARGET_MISMATCH','Frozen attachment belongs to another Foundation.');
    const stat=await fs.lstat(attachment.stagedPath);
    invariant(stat.isFile()&&!stat.isSymbolicLink()&&stat.size===material.size&&stat.size<=require('../codex/attachment-config').maxFileBytes,'STALE_REVISION','Frozen Foundation attachment changed.');
    const bytes=await fs.readFile(attachment.stagedPath);
    invariant(bytes.length===material.size&&'sha256:'+require('./atomic-store').sha256(bytes)===material.hash,'STALE_REVISION','Frozen Foundation attachment hash changed.');
    attachments.push(attachment.kind==='text'?{...attachment,inlineText:bytes.subarray(0,256*1024).toString('utf8'),inlineTextTruncated:bytes.length>256*1024}:attachment);
   }
   invariant(service.phaseTurnAdapter&&typeof service.chatService.prepareIdeaArchitectPhaseScope==='function','CYCLE_LEASE_REQUIRED','Foundation needs its native phase model admission.');
   const stageInstructions=require('./stage-instruction-parts');
   const instructionSet=stageInstructions.selection(workspace.metadata);
   const part=stageInstructions.renderParts(instructionSet);
   const send=signal=>service.chatService.sendIdeaArchitectMessage({
    userRulesLocale:instructionSet?.locale,
    ...phaseTurnBinding({store,workspaceId,operation,conversation:true,projectPath}),
    nativePhaseScope:service.chatService.prepareIdeaArchitectPhaseScope({projectPath,workspaceId,stage:'IDEA',threadId:operation.thread_id||null,title:`${workspace.metadata.title} · IDEA`,accessMode:request.accessMode}),
    selectedProfile:request.selectedProfile,signal,projectPath,workspaceId,operationId,stage:'IDEA',accessMode:request.accessMode,
    transactionRoot:transaction.worktree,instructionRoot:service.promptLibrary.root,developerInstructions:f.developerInstructions,
    text:part('foundationCommand')+part('foundationTask',{text:request.text}),
    displayText:'Начать разработку идеи',hideUserMessage:true,deferVisibility:true,foundationLaunchId:f.launchId,
    preparedAttachments:attachments,materialRecords:f.materialRecords,title:`${workspace.metadata.title} · IDEA`,
    turnContext:part('foundationContext'),
    observeModelWait:action=>service.observeStageModel(frame,action),
    readMaterial:args=>service.foundationMaterialService.readFrozenMaterial(workspaceId,f.launchId,args),
    openArchive:args=>service.foundationMaterialService.openFrozenArchive(workspaceId,f.launchId,{...args,transactionRoot:transaction.worktree}),
    onThreadCreated:async threadId=>{operation=await store.recordOperation(workspaceId,{operation_id:operationId,thread_id:threadId});await native.writeReceipt(workspaceId,f.requestId,{thread_id:threadId});},
    onInstructionApplied:async({hash})=>native.writeReceipt(workspaceId,f.requestId,{instruction_hash:hash}),
    onStarted:async checkpoint=>{operation=(await service.phaseTurnAdapter.recordExecutionStarted({store,workspaceId,operationId},checkpoint)).operation;await native.writeReceipt(workspaceId,f.requestId,{thread_id:checkpoint.threadId,turn_id:checkpoint.turnId});},
    onNativeResult:async turn=>{operation=await results.saveWorkResult({store,workspaceId,operation,turn});}
   });
   state=await service.phaseTurnAdapter({store,workspaceId,operationId,conversation:true},send);
   if(state.phase==='error')throw Object.assign(Error(state.error?.userMessage||state.error?.message||'Foundation model turn failed.'),{code:state.error?.code||'FOUNDATION_TURN_FAILED'});
   if(!operation.work_result)operation=await results.saveWorkResult({store,workspaceId,operation,turn:state.ideaArchitectTurn});
  }
  if(!journal){
   const {meaningfulDocument}=require('./foundation-launch-service');
   for(const file of ['IDEA.md','DECISIONS.md'])invariant(meaningfulDocument(await fs.readFile(path.join(transaction.worktree,file),'utf8')),'FOUNDATION_DOCUMENTS_MISSING','Foundation did not save meaningful IDEA.md and DECISIONS.md.');
   await service.phaseTurnAdapter.boundary({store,workspaceId,operationId});
   await native.writeReceipt(workspaceId,f.requestId,{status:'COMMITTING',committing_at:new Date().toISOString(),thread_id:state.ideaArchitectTurn.threadId,turn_id:state.ideaArchitectTurn.turnId,model_id:state.ideaArchitectTurn.modelId||null});
   journal=await store.commitTransaction(workspaceId,operation.transaction_id,{clientRequestId:operationId});
  }
  receipt=await readJson(native.receiptPath(workspaceId,f.requestId),null);
  const completed=await native.completeCommitted({workspaceId,requestId:f.requestId,launchId:f.launchId,receipt,state,journal});
  operation=await store.recordOperation(workspaceId,{operation_id:operationId,status:'COMMITTED',current_step:null,last_error:null,completed_at:new Date().toISOString(),committed_revision:journal.revision,last_turn_id:state.ideaArchitectTurn.turnId,model_id:state.ideaArchitectTurn.modelId||null});
  return {...state,ideaArchitect:{workspaceId,stage:'IDEA',committed:true,journal,foundation:completed.completedFoundation,receipt:completed.committedReceipt}};
 }catch(error){
  await store.recordOperation(workspaceId,{operation_id:operationId,status:'PAUSED',last_error:{code:error.code||'FOUNDATION_START_PAUSED',message:String(error.message||error).slice(0,500)}}).catch(()=>{});throw error;
 }finally{frame.active=false;service.localStageCallbacks.delete(frame);service.localActivityChanged(frame);}
}

// Called only after the phase owner has proved the whole native turn stopped.
async function cancel(service,{store,workspaceId,operation}){
 const native=service.foundationLaunchService,f=operation.foundation_start,receipt=await readJson(native.receiptPath(workspaceId,f.requestId),null);assertReceipt(operation,receipt);
 if(await store.committedMessage(workspaceId,operation.operation_id)){await resume(service,{workspaceId,operationId:operation.operation_id});return {committed:true};}
 invariant(receipt.status!=='COMMITTED','PHASE_ALREADY_PUBLISHED','Committed Foundation cannot be discarded.');
 if(receipt.status==='CANCELLED')return;
 await store.abortTransaction(workspaceId,operation.transaction_id);
 await service.foundationMaterialService.discardSnapshot(workspaceId,f.launchId);
 const current=await store.getWorkspace(workspaceId);
 if(current.foundation?.status==='STARTING'&&current.foundation.active_launch_id===f.launchId)await store.setFoundationLaunchState(workspaceId,{status:'EDITABLE',launchId:f.launchId});
 await native.writeReceipt(workspaceId,f.requestId,{status:'CANCELLED',cancelled_at:new Date().toISOString(),cleanup_status:'DONE'});
}
module.exports={prepare,resume,cancel,assertPrepared,assertReceipt};
