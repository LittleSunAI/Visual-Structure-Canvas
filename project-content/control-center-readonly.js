'use strict';
const {invariant}=require('../multi-project/errors');
const {savedRevision,savedFields,savedPage,savedBriefText}=require('../multi-project/control-center-read-utils');
const {fingerprint}=require('./contracts');
const {ContentConversations}=require('./conversations');
const {readContentLinkedArtifacts,readContentSavedTurn}=require('./control-center-artifacts');
const {aggregateNativeTurnUsage}=require('../multi-project/control-center-usage');
// Small saved-operation projection. It never reads conversations,materials or child runs.
async function readContentOverviewBriefReadonly({store,context,task,operation,signal}){
 const options={signal,maxBytes:64*1024},taskId=task.id;
 invariant(!operation||operation.projectId===context.projectId&&operation.taskId===taskId&&operation.id===task.currentOperationRef,'TARGET_MISMATCH','Content overview operation is foreign.');
 const input=operation?await store.readReadonly(context.projectId,'inputs',operation.inputRef.id,options):null;
 invariant(!operation||input&&fingerprint(input)===operation.inputHash&&input.taskSnapshot?.id===taskId&&input.taskSnapshot.projectId===context.projectId,'CONTENT_INPUT_CORRUPT','Captured content overview input is unavailable or foreign.');
 invariant(!operation||input.requestHash===operation.requestHash&&fingerprint(input.request)===operation.requestHash&&input.request.projectId===context.projectId&&input.request.taskId===taskId&&input.request.type===operation.type&&input.request.commandId===operation.commandId,'CONTENT_INPUT_CORRUPT','Content overview command differs from immutable input.');
 const latestTask=await store.readReadonly(context.projectId,'tasks',taskId,options),latestOperation=operation?await store.readReadonly(context.projectId,'operations',operation.id,options):null;
 invariant(savedRevision([task,operation])===savedRevision([latestTask,latestOperation]),'CENTER_READ_CHANGED','Content overview task or operation changed during read.');
 const revision=savedRevision([task,operation,input]),assignment=savedBriefText(input?.request?.payload?.text),requirements=input?.taskSnapshot?.requirements??null,length=requirements?.length;
 return {revision,brief:{binding:{projectId:context.projectId,ownerType:'project-content',nativeKind:'content-task',ownerId:taskId,revision,operationId:operation?.id??null},operationKind:'content-task',command:operation?.type??null,role:typeof operation?.role==='string'?operation.role:null,assignment,requirements:requirements?{language:savedBriefText(requirements.language,40),length:length&&typeof length==='object'?{unit:typeof length.unit==='string'?length.unit:null,min:Number.isSafeInteger(length.min)&&length.min>=0?length.min:null,max:Number.isSafeInteger(length.max)&&length.max>=0?length.max:null}:null}:null,savedOnly:true,partial:!assignment,capturedOperation:!!operation}};
}
async function readContentSelectionReadonly({store,context,target}){
 const {signal}=target,taskId=target.taskId??target.ownerId;
 invariant(target.nativeKind==='content-task'&&target.ownerId===taskId,'TARGET_MISMATCH','Exact native content task is required.');
 const task=await store.readReadonly(context.projectId,'tasks',taskId,{signal});invariant(task,'CENTER_DETAIL_UNAVAILABLE','Native content task is unavailable.');
 const operationId=target.operationId===undefined?task.currentOperationRef:target.operationId;
 invariant(target.operationId===undefined||target.operationId===null&&task.currentOperationRef===null||typeof operationId==='string'&&operationId,'TARGET_MISMATCH','Explicit native content operation is invalid.');
 const operation=operationId?await store.readReadonly(context.projectId,'operations',operationId,{signal}):null;
 invariant(!operationId||operation?.taskId===taskId,'TARGET_MISMATCH','Native content operation belongs to another task or is absent.');
 const input=operation?await store.readReadonly(context.projectId,'inputs',operation.inputRef.id,{signal}):null;
 invariant(!operation||input&&fingerprint(input)===operation.inputHash&&input.taskSnapshot?.id===taskId,'CONTENT_INPUT_CORRUPT','Native operation input snapshot is missing, changed or foreign.');
 invariant(!operation||input.requestHash===operation.requestHash&&fingerprint(input.request)===operation.requestHash&&input.request.projectId===context.projectId&&input.request.taskId===taskId&&input.request.type===operation.type&&input.request.commandId===operation.commandId,'CONTENT_INPUT_CORRUPT','Native operation identity differs from its immutable captured command.');
 return {taskId,task,operationId,operation,input};
}
async function readContentSection({store,context,target,nativeMailbox=null,linkedWorkflowReadonly=null,linkedExecutionReadonly=null}){
 const {section,signal}=target,{taskId,task,operationId,operation,input}=await readContentSelectionReadonly({store,context,target});
 const sourceRevision=savedRevision([task,operation,input]),issues=[],page=values=>savedPage(values,target,sourceRevision),frozen=input?.taskSnapshot??null;let data,savedTurn=null,turnIdentity=null,executionChildren=null;
 for(const key of ['threadId','turnId'])if(target[key]!==undefined)invariant(typeof target[key]==='string'&&target[key]&&target[key].length<=250&&!/[\r\n\0]/u.test(target[key]),'TARGET_MISMATCH','Exact content turn identity is invalid.');
 const acceptedDecision=operation?.pairedAcceptanceRef??(input?.application?{acceptedSetRef:input.application.acceptedSetRef,acceptedSetHash:input.application.acceptedSetHash}:null);
 const readTurn=async()=>{const value=await readContentSavedTurn({store,projectId:context.projectId,operation,input,target});if(value){savedTurn=value;turnIdentity=savedFields(value.value.native,['threadId','turnId']);}return value;};
 if(target.reference!==undefined){
  invariant(operation&&typeof target.reference==='string'&&['materials','chats'].includes(section),'TARGET_MISMATCH','Exact content artifact opening needs its native operation.');
  const pinned=Object.entries(input.roleAssignments||{}).filter(([,assignment])=>assignment.promptRef?.id===target.reference);
  if(section==='materials'&&pinned.length){invariant(pinned.length===1,'TARGET_MISMATCH','Select one exact captured role instruction.');const [role,assignment]=pinned[0];invariant(target.channel===undefined||target.channel===role,'TARGET_MISMATCH','Pinned instruction belongs to another captured role.');invariant(target.expectedDocumentHash===undefined||target.expectedDocumentHash===assignment.promptRef.hash,'CONTENT_PROMPT_PIN_CHANGED','Captured instruction version changed.');const pin=await require('./prompt-pins').readContentPromptPinReadonly({store,projectId:context.projectId,ref:assignment.promptRef,role,signal});data={instruction:{role,promptRef:assignment.promptRef,pin,identityAndHashVerified:true,scope:'captured-operation-role-instruction'}};}
  else if(section==='materials'&&target.reference.startsWith('accepted:')){
   invariant(acceptedDecision?.acceptedSetRef?.kind==='accepted'&&target.reference==='accepted:'+acceptedDecision.acceptedSetRef.id&&/^sha256:[a-f0-9]{64}$/u.test(acceptedDecision.acceptedSetHash),'TARGET_MISMATCH','Select the exact accepted set from this operation.');
   invariant(target.expectedDocumentHash===undefined||target.expectedDocumentHash===acceptedDecision.acceptedSetHash,'CONTENT_ACCEPTED_SET_CHANGED','Selected accepted set version differs from its captured decision.');
   const value=await store.readReadonly(context.projectId,'accepted',acceptedDecision.acceptedSetRef.id,{signal});
   invariant(value&&value.projectId===context.projectId&&value.taskId===taskId&&value.id===acceptedDecision.acceptedSetRef.id&&fingerprint(value)===acceptedDecision.acceptedSetHash&&Array.isArray(value.items),'CONTENT_ACCEPTED_SET_CHANGED','Accepted content set is missing, changed or belongs to another task.');
   const ownerRoot=(await store.locationsReadonly(context.projectId,{signal})).root;
   data={acceptedSet:{decision:acceptedDecision,header:savedFields(value,['id','sourceOperationId','operationType','createdAt','revision']),items:savedPage(value.items,target,savedRevision([ownerRoot,context.projectId,sourceRevision,acceptedDecision])),identityAndHashVerified:true,currentSourceVerified:false}};
  }
  else if(target.reference===operation.turn?.receiptRef?.fileId){const turn=await readTurn();invariant(turn,'CENTER_DETAIL_UNAVAILABLE','Saved native content turn is not recorded.');data={turn,scope:'current-saved-native-invocation',fullRoleHistoryKnown:false,providerModelConfirmed:false};issues.push({code:'CONTENT_SAVED_TURN_NOT_FULL_HISTORY'});}
  else{invariant(section==='materials','TARGET_MISMATCH','Only the saved native invocation can open in this content channel.');data={artifacts:await readContentLinkedArtifacts({store,projectId:context.projectId,operation,target})};}
 }
 else if(section==='overview')data={task:savedFields(task,['id','title','revision','createdAt','updatedAt','currentOperationRef']),request:input?.request??null,taskSnapshot:frozen,operation};
 else if(section==='work'){const relatedOperations={previous:input?.taskSnapshot?.currentOperationRef??null,current:task.currentOperationRef};for(const id of new Set(Object.values(relatedOperations).filter(id=>id&&id!==operationId))){const linked=await store.readReadonly(context.projectId,'operations',id,{signal});invariant(linked?.taskId===taskId,'TARGET_MISMATCH','Related Content operation belongs to another task or is absent.');}data={relatedOperations,operation,requestText:typeof input?.request?.payload?.text==='string'?input.request.payload.text:typeof input?.request?.payload?.instruction==='string'?input.request.payload.instruction:null,preparation:input?.preparation?savedFields(input.preparation,['schemaVersion','fixMode','requestText','selection','taskRevision']):null,preparationJobs:input?.preparation?page(input.preparation.jobs??[]):null,application:input?.application??null,analysisBaseline:input?.analysisBaseline??null,evaluationSelection:input?.evaluationSelection??null,receiving:input?.receiving??null};}
 else if(section==='chats'){
  invariant(target.channel!=='executor','CENTER_SECTION_UNAVAILABLE','Executor channel belongs to the linked native Workflow.');
  const nativeMessageReader=nativeMailbox?async({role,messageId})=>{
   const command=await store.readReadonly(context.projectId,'commands',messageId,{signal}),ref=command?.receipt?.nativeRef,{physicalPath}=require('../multi-project/model-source-permissions');
   invariant(ref?.kind==='content-native-mailbox'&&ref.projectId===context.projectId&&ref.taskId===taskId&&ref.role===role&&ref.messageId===messageId&&ref.owner?.kind==='project-content'&&ref.owner.ownerId===`${context.projectId}:${taskId}`&&ref.owner.taskId===taskId&&ref.owner.role===role&&physicalPath(ref.projectRoot)===physicalPath(context.sourceRoot)&&physicalPath(command.receipt.sourceRoot)===physicalPath(context.sourceRoot),'CONTENT_NATIVE_MAILBOX_CHANGED','Saved native message differs from its captured task, role or source root.');
   const ownerOperation=await store.readReadonly(context.projectId,'operations',ref.operationId,{signal});invariant(ownerOperation?.taskId===taskId&&ownerOperation.inputHash===ref.inputHash,'CONTENT_NATIVE_MAILBOX_CHANGED','Saved native message operation has a different task or input.');
   const value=await nativeMailbox.inspectReadonly({projectRoot:context.sourceRoot,threadId:ref.threadId,owner:ref.owner,messageId,nativeCwd:ref.nativeCwd,expectedPayloadHash:ref.payloadHash,signal});
   invariant(savedRevision([command,ownerOperation])===savedRevision([await store.readReadonly(context.projectId,'commands',messageId,{signal}),await store.readReadonly(context.projectId,'operations',ref.operationId,{signal})]),'CENTER_READ_CHANGED','Native mailbox command/operation changed during read.');return value;
  }:null;
  data=await new ContentConversations({store}).readReadonly(context.projectId,taskId,{role:target.channel,cursor:target.cursor,limit:target.limit,signal,nativeMessageReader});if(!data.coverage.complete)issues.push({code:data.coverage.code||'CONTENT_CHANNEL_PARTIAL'});
  invariant(target.threadId===undefined||data.threadId===target.threadId,'TARGET_MISMATCH','Native Content channel belongs to another thread.');invariant(target.turnId===undefined||operation?.turn?.role===target.channel&&operation.turn.turnId===target.turnId,'TARGET_MISMATCH','Select the exact Content operation for this turn.');
  if(operation?.turn?.role===target.channel&&data.messages.some(message=>message.speaker==='assistant'&&message.clientRequestId===operation.turn.id&&(!message.presentation||target.threadId!==undefined||target.turnId!==undefined))){const saved=await readTurn();if(saved)data={...data,messages:data.messages.map(message=>{const presentation=require('./turn-presentation').contentMessagePresentation(saved.value,message);return presentation?{...message,presentation:{...presentation,reference:saved.reference,receiptHash:saved.hash}}:message;})};}
 }else if(section==='materials'){
  const list=target.list??'selected';invariant(['selected','instructions','groups'].includes(list),'TARGET_MISMATCH','Unknown native content material list.');
  const selected=frozen?.selectedMaterialIds??task.selectedMaterialIds,groups=frozen?.groups??task.groups,instructions=input?.instructions||[],source=list==='selected'?selected.map(materialId=>({materialId,requirements:(frozen?.materialRequirements??task.materialRequirements)?.[materialId]??null})):list==='groups'?groups:instructions;
  data={list,page:savedPage(source,{...target,list},sourceRevision),counts:{selected:selected.length,instructions:instructions.length,groups:groups.length},scope:frozen?'captured-operation-input':'future-task-selection',importAssignments:input?.preparation?.importAssignments??null,materialRequirements:frozen?.materialRequirements??task.materialRequirements??null};
 }
 else if(section==='checks'){
  const artifacts=operation?await readContentLinkedArtifacts({store,projectId:context.projectId,operation,target}):null;
  data={operationId:operation?.id??null,inputHash:operation?.inputHash??null,resultRef:operation?.resultRef??null,applicationReviewRefs:operation?.applicationReviewRefs??null,preparationBoundaryRef:operation?.preparationBoundaryRef??null,artifacts,verifiedVerdicts:null,currentSourceVerified:false};issues.push({code:'CONTENT_CURRENT_REVIEW_SUBJECT_NOT_REVALIDATED'});
 }else if(section==='changes'){
  data={operationId:operation?.id??null,operationKind:operation?.type??null,taskTitle:input?.taskSnapshot?.title??null,application:input?.application??null,handoffs:page(operation?.handoffs??[]),changedFiles:null};issues.push({code:'CONTENT_CHANGE_INVENTORY_REQUIRES_LINKED_RUN'});
  const enriched=[];
  for(const handoff of data.handoffs.items){
   if(!handoff.native){enriched.push(handoff);continue;}
   try{invariant(linkedWorkflowReadonly,'CONTENT_LINKED_RUN_UNAVAILABLE','Linked native readonly owner is unavailable.');const linkedRun=await linkedWorkflowReadonly({operation,handoff});enriched.push({...handoff,linkedRun});}
   catch(error){if(signal?.aborted)throw error;const code=error.code||'CONTENT_LINKED_RUN_UNAVAILABLE';enriched.push({...handoff,linkedRun:{identityAndParentVerified:false,code}});issues.push({code:'CONTENT_LINKED_RUN_UNCONFIRMED',handoffId:handoff.handoffId,reason:code});}
  }
  data.handoffs={...data.handoffs,items:enriched};
 }else if(section==='errors')data={operationId:operation?.id??null,...savedFields(operation,['status','error','lastError','recovery','stopProof','turn'])};
 else if(section==='result')data={operationId:operation?.id??null,...savedFields(operation,['status','resultRef','applicationReviewRefs','preparationBoundaryRef','completedAt','updatedAt']),acceptedSetRef:acceptedDecision?.acceptedSetRef??operation?.acceptedSetRef??null,acceptedSetHash:acceptedDecision?.acceptedSetHash??null,handoffCount:Array.isArray(operation?.handoffs)?operation.handoffs.length:null,artifacts:operation?await readContentLinkedArtifacts({store,projectId:context.projectId,operation,target}):null,actualArtifactsVerified:false};
 else if(section==='events'){
  const rows=[],validTime=value=>typeof value==='string'&&Number.isFinite(Date.parse(value)),saved=operation?.turn?.receiptRef?await readTurn():null;
  if(operation){
   const base={operationId:operation.id,operationKind:operation.type,source:'native-content-operation'};
   if(validTime(operation.createdAt))rows.push({...base,eventId:operation.id+':created',type:'content-operation-created',at:operation.createdAt,commandId:operation.commandId});
   else issues.push({code:'CONTENT_CREATED_TIME_NOT_RECORDED'});
   if(validTime(operation.updatedAt))rows.push({...base,eventId:operation.id+':revision:'+operation.revision,type:'content-operation-recorded',at:operation.updatedAt,revision:operation.revision,recordedStatus:operation.status});
   else issues.push({code:'CONTENT_REVISION_TIME_NOT_RECORDED'});
   if(saved)rows.push({...base,eventId:operation.id+':native:'+operation.turn.id,type:'content-native-turn-receipt',at:null,role:saved.value.role,invocationId:saved.value.id,...saved.value.native,reference:saved.reference,receiptHash:saved.hash,identityAndHashVerified:true,modelId:saved.value.result?.modelId??null,reasoningEffort:saved.value.result?.reasoningEffort??null});
  }
  data={operationId:operation?.id??null,events:page(rows),source:'selected-native-content-operation-facts',fullLifecycleHistory:false};issues.push({code:'CONTENT_FULL_EVENT_HISTORY_NOT_RETAINED'});
 }
 else if(section==='settings'){const saved=operation?.turn?.receiptRef?await readTurn():null;data={historical:frozen?{operationId:operation.id,inputHash:operation.inputHash,settings:frozen.settings,requirements:frozen.requirements,materialRequirements:frozen.materialRequirements??null,groups:frozen.groups,roleAssignments:input.roleAssignments??null}:null,future:{taskRevision:task.revision,settings:task.settings,requirements:task.requirements,materialRequirements:task.materialRequirements??null,groups:task.groups},recordedInvocation:saved?{reference:saved.reference,receiptHash:saved.hash,role:saved.value.role,native:saved.value.native,promptRef:saved.value.promptRef,modelId:saved.value.result?.modelId??null,reasoningEffort:saved.value.result?.reasoningEffort??null,instructionDelivery:saved.value.result?.instructionDelivery??null}:null,providerModelConfirmed:false};}
 else if(section==='statistics'){
  const saved=operation?await readTurn():null,receipt=saved?.value,pair=receipt?.native.threadId&&receipt.native.turnId?{projectId:context.projectId,threadId:receipt.native.threadId,turnId:receipt.native.turnId}:null,usage=receipt?.result?.usage;
  if(target.threadId!==undefined||target.turnId!==undefined)invariant(pair,'TARGET_MISMATCH','Exact native content turn was not retained.');
  data={turn:operation?.turn??null,usage:aggregateNativeTurnUsage({expectedTurns:pair?[pair]:[],samples:pair&&(usage?.counterBasis==='explicit-last'||usage?.last&&usage.counterBasis===undefined)?[{...pair,usage,source:'native-content-turn-receipt'}]:[],sourceComplete:false}),receipt:saved?{reference:saved.reference,hash:saved.hash,native:receipt.native,role:receipt.role,modelId:receipt.result?.modelId??null,reasoningEffort:receipt.result?.reasoningEffort??null}:null,scope:'current-saved-native-invocation',spendTotal:null,providerModelConfirmed:false};issues.push({code:'CONTENT_FULL_TURN_USAGE_HISTORY_UNKNOWN'});
 }
 else throw Object.assign(new Error('Unknown native content section.'),{code:'CENTER_SECTION_UNAVAILABLE'});
 if(['overview','settings'].includes(section)&&linkedExecutionReadonly){executionChildren=await linkedExecutionReadonly({operation});issues.push(...executionChildren.coverage.issues);}
 const latestTask=await store.readReadonly(context.projectId,'tasks',taskId,{signal}),latestOperation=operationId?await store.readReadonly(context.projectId,'operations',operationId,{signal}):null;
 invariant(savedRevision([task,operation])===savedRevision([latestTask,latestOperation]),'CENTER_READ_CHANGED','Native content task/operation changed during read.');
 return {projectId:context.projectId,nativeProjectId:context.projectId,ownerType:'project-content',nativeKind:'content-task',ownerId:taskId,taskId,operationId:operation?.id??null,...(executionChildren?{executionChildTargets:executionChildren.targets,executionChildCoverage:executionChildren.coverage}:{}),...turnIdentity,...(target.reference!==undefined?{reference:target.reference}:{}),section,data,sourceRevision:savedTurn?{owner:sourceRevision,turn:savedTurn.hash}:sourceRevision,coverage:{complete:!issues.length,issues,source:'native-content-task'}};
}
module.exports={readContentSection,readContentSelectionReadonly,readContentOverviewBriefReadonly};
