'use strict';
const {invariant}=require('../multi-project/errors');
const {savedRevision,savedFields,savedPage}=require('../multi-project/control-center-read-utils');
const {aggregateNativeTurnUsage}=require('../multi-project/control-center-usage');
async function readManagedSection({store,context,target,usageForContext=null,registry=null,managedLiveReadonly=null}){
 const taskId=target.taskId??target.ownerId,{signal,section}=target;
 invariant(target.nativeKind==='managed-task'&&target.ownerId===taskId,'TARGET_MISMATCH','Exact managed task is required.');
 invariant(target.runId===undefined||typeof target.runId==='string'&&target.runId,'TARGET_MISMATCH','Explicit managed run is invalid.');
 const options={signal,...(target.runId===undefined?{}:{runId:target.runId})},snapshot=await store.getTaskReadonly(context.sourceRoot,taskId,options);
 invariant(snapshot,'CENTER_DETAIL_UNAVAILABLE','Native managed task is absent.');
 const {task,state,selectedRunId:runId}=snapshot;invariant(task.projectId===context.projectId,'TARGET_MISMATCH','Managed task belongs to another native project.');
 invariant(target.runId===undefined||task.runIds.includes(runId),'TARGET_MISMATCH','Managed historical run is not linked.');
 const sourceRevision=savedRevision(snapshot),issues=[],page=values=>savedPage(values??[],target,sourceRevision);if(!snapshot.coverage.complete)issues.push({code:snapshot.coverage.reason});
 const documents=[];let data,timelineRevision=null,workflowRevision=null,usageRevision=null,usageIdentity=null;
 const flow=state?.lightweightFlow,planFlag=typeof flow?.usePlan==='boolean'?flow.usePlan:null,binding=state?.planBinding?.source,bindingFlag=binding==='none'?false:['attached','generated'].includes(binding)?true:null;
 const conflict=planFlag!==null&&bindingFlag!==null&&planFlag!==bindingFlag,planRequired=conflict?null:planFlag??bindingFlag,verificationRequired=typeof flow?.useVerificationPlan==='boolean'?flow.useVerificationPlan:null;
 const planApplicability={required:planRequired,source:'frozen-native-run',mode:conflict?'conflict':planRequired===false?'none':binding??(planRequired===true?'planned':'unknown')},verificationPlanApplicability={required:verificationRequired,source:'frozen-native-run'};
 const history=Array.isArray(task.settingsHistory)?task.settingsHistory:[],historicalSettings=revision=>Number.isSafeInteger(revision)?history.find(item=>item.revision===revision&&item.settings&&typeof item.settings==='object'):null;
 if(['work','checks'].includes(section)&&conflict)issues.push({code:'MANAGED_PLAN_APPLICABILITY_CONFLICT'});

 const document=async name=>{const value=await store.readRunDocumentReadonly(context.sourceRoot,taskId,runId,name,{signal});documents.push([name,value]);if(value===null)issues.push({code:'MANAGED_DOCUMENT_NOT_RECORDED',name});return value;};
 if(target.reference!==undefined&&section==='settings'){
  invariant(typeof target.reference==='string'&&/^settings-revision:[1-9][0-9]{0,14}$/u.test(target.reference),'TARGET_MISMATCH','Exact historical settings revision is required.');const revision=Number(target.reference.slice('settings-revision:'.length)),saved=historicalSettings(revision);invariant(saved,'CENTER_SECTION_UNAVAILABLE','Historical native settings revision is not retained.');data={scope:'immutable-task-settings-history',revision,settings:saved.settings,createdAt:saved.createdAt??null};
 }
 else if(target.reference!==undefined){invariant(section==='materials'&&typeof target.reference==='string','TARGET_MISMATCH','Exact managed document opening belongs to materials.');invariant(target.expectedDocumentHash===undefined||typeof target.expectedDocumentHash==='string'&&/^sha256:[0-9a-f]{64}$/.test(target.expectedDocumentHash),'TARGET_MISMATCH','Exact saved document hash is invalid.');const value=await document(target.reference);invariant(target.expectedDocumentHash===undefined||value!==null&&savedRevision(value)===target.expectedDocumentHash,'CENTER_READ_CHANGED','Saved native document changed since selection.');data={document:{reference:target.reference,value,contentProjectionHash:value===null?null:savedRevision(value),acceptanceRevalidated:false,scope:{taskId,runId}}};}
 else if(section==='overview'){
  // This is a projection of the selected saved run, not the task's future form.
  // Read no plan/history documents merely to paint the task overview.
  const part=state?.partSnapshot??state?.completedParts?.at(-1)??null;
  const matches=part&&Number.isSafeInteger(part.settingsRevision)?history.filter(item=>item.revision===part.settingsRevision&&item.settings&&typeof item.settings==='object'):[];
  const inline=part?.settings&&typeof part.settings==='object'&&!Array.isArray(part.settings)?part.settings:null;
  const settings=inline??(matches.length===1?matches[0].settings:null),settingsSource=inline?'part-snapshot':matches.length===1?'immutable-task-settings-history':matches.length>1?'ambiguous':'not-recorded';
  const settingKeys=['usePlan','planSource','implementationMode','stepCheckEnabled','useVerificationPlan','verificationLevel','stepVerificationLevel','verificationParticipation','agentMode','finalChecks','finalVerificationMode','visualVerificationMode','maxCorrectionCycles','independentStepReview'];
  const receipts=(part?.nativeTurnReceipts||[]).filter(receipt=>part.threadId&&part.turnId&&receipt.threadId===part.threadId&&receipt.turnId===part.turnId);
  const actual=receipts.length===1?receipts[0]:null;
  data={task:savedFields(task,['taskId','title','revision','createdAt','updatedAt','intent','requirements','sourceSet','accessMode','accessGrantRef','transferRoute','directOrder','documentManifests','origin','implementationHandoff','selectedRunId','runIds']),run:savedFields(state,['runId','revision','createdAt','startedAt','updatedAt','finishedAt','phase','canonicalStage','runStatus','cursor','activePart','partSnapshot','retry','recovery','recoveryState','coordination','error','pendingTransition','pauseResume','pauseRequested','interruptRequested','planBinding','planRevision']),conditions:{source:'saved-native-run',subject:{taskId,runId,...savedFields(part,['partId','generation','role','threadId','turnId','completedAt'])},issuance:state?.partSnapshot?'current-snapshot':part?'last-completed-part':'not-recorded',planApplicability,verificationPlanApplicability,flowSettings:flow?savedFields(flow,[...settingKeys,'verificationChecks']):null,settings:settings?savedFields(settings,settingKeys):null,settingsSource,settingsRevision:part?.settingsRevision??null,...(!inline&&matches.length===1?{settingsReference:'settings-revision:'+part.settingsRevision}:{}),configuredModel:part?.modelProfile??null,actualTurn:actual?savedFields(actual,['threadId','turnId','modelId','reasoningEffort']):null,accessMode:part?.accessMode??null,pauses:{flow:flow?.pause??null,run:state?.pauseResume??null},currentSourceVerified:false}};
  if(part&&!settings)issues.push({code:'MANAGED_OVERVIEW_SETTINGS_NOT_RECORDED',reason:settingsSource});
  if(!part)issues.push({code:'MANAGED_OVERVIEW_ISSUANCE_NOT_RECORDED'});
 }
 else if(section==='work')data={planSteps:page(state?.planSteps),planBinding:state?.planBinding??null,planRevision:state?.planRevision??null,plan:state&&planRequired!==false?await document('plan'):null,planApplicability,lightweightFlow:state?.lightweightFlow??null,activePart:state?.activePart??null,partSnapshot:state?.partSnapshot??null,completedParts:state?.completedParts??[]};
 else if(section==='checks'){
  signal?.throwIfAborted();
  invariant(task.taskId===taskId&&(target.projectId===undefined||target.projectId===context.projectId)&&(target.runId===undefined||target.runId===runId)&&(!state||state.taskId===taskId&&state.runId===runId),'TARGET_MISMATCH','Native checks belong to another task or run.');
  invariant(['audits','defects','fixCycles','attempts'].includes(target.list===undefined?'audits':target.list),'TARGET_MISMATCH','Unknown native checks list.');
  data={subject:{runId,runRevision:state?.revision??null,projectBaseline:state?.projectBaseline??null,candidate:state?.candidateSnapshotRef??null},verificationPlan:state&&verificationRequired!==false?await document('verificationPlan'):null,verificationPlanApplicability,...savedFields(state,['gateState','fixState','pendingHumanChecks','activeHumanCheck','humanCheckResults','finalTests','namedVerification','findingRefs']),currentSourceVerified:false};
  data.nativeChecks=require('./control-center-checks-readonly').projectNativeChecks({snapshot,projectId:context.projectId,taskId,runId,target,verificationPlan:data.verificationPlan,planApplicability,verificationPlanApplicability});
  if(!data.nativeChecks.fieldCoverage.complete)issues.push({code:'MANAGED_NATIVE_CHECK_FIELDS_INCOMPLETE',path:'data.nativeChecks.fieldCoverage'});
 }
 else if(section==='materials'){
  invariant(target.list===undefined||['sources','documents'].includes(target.list),'TARGET_MISMATCH','Unknown native materials list.');
  if(target.list==='documents'){
   const manifest=[];
   // Two existing run documents only, on demand. Never interpret a locator/path
   // supplied by a renderer as a native document or scan the source project.
   for(const reference of ['plan','verificationPlan']){
    const value=await store.readRunDocumentReadonly(context.sourceRoot,taskId,runId,reference,{signal});documents.push([reference,value]);
    manifest.push({reference,available:value!==null,contentProjectionHash:value===null?null:savedRevision(value),...savedFields(value,['title','kind','status','revision','version','createdAt','updatedAt']),subject:{taskId,runId},acceptanceRevalidated:false});
   }
   data={documents:savedPage(manifest,target,savedRevision([sourceRevision,manifest])),scope:'selected-native-run-documents',planApplicability,verificationPlanApplicability,acceptanceRevalidated:false};
  }else data={sources:page(task.sourceSet.members),sourceScope:'current-task-source-set',sourceSetRevision:task.sourceSet.revision??null,requirements:task.requirements,documentManifests:task.documentManifests,foundation:state?.foundation??null,implementationHandoff:task.implementationHandoff??null};
 }
 else if(section==='changes'){
  invariant((target.projectId===undefined||target.projectId===context.projectId)&&task.taskId===taskId&&(!state||state.taskId===taskId&&state.runId===runId),'TARGET_MISMATCH','Native file receipts belong to another task or run.');
  invariant(target.list===undefined||['fileEffects','receipts'].includes(target.list),'TARGET_MISMATCH','Unknown native changes list.');
  const receipts=[];if(target.list==='receipts')for(const part of state?.completedParts||[]){
   if(!part||typeof part!=='object'||Array.isArray(part)||part.receipts!==undefined&&!Array.isArray(part.receipts)){issues.push({code:'MANAGED_FILE_RECEIPTS_INVALID'});continue;}
   for(const [receiptIndex,receipt]of (part.receipts||[]).entries())if(receipt?.kind==='file-change')receipts.push({...savedFields(part,['partId','operationId','generation','role','threadId','turnId','completedAt','candidateVersion','candidateRootHash']),receiptIndex,receipt:savedFields(receipt,['kind','status','paths','path','relativePath','version','revision','hash','beforeHash','afterHash','reference'])});
  }
  data={fileEffects:target.list==='receipts'?{pageNotRequested:true}:page(state?.fileEffects),nativeReceipts:target.list==='receipts'?page(receipts):{pageNotRequested:true},executionLedger:state&&target.list===undefined?await document('executionLedger'):null,completeMutationInventory:false,readAuditAvailable:false,currentSourceVerified:false};
 }
 else if(section==='errors'){
  invariant(!state||state.taskId===taskId&&state.runId===runId,'TARGET_MISMATCH','Native errors belong to another task or run.');
  const recorded=Boolean(flow&&Object.hasOwn(flow,'failure'));
  data={...savedFields(state,['error','retry','recovery','recoveryState','recoveryReason','resourceWait','pendingTransition','coordination']),savedRunFailure:{source:'lightweightFlow.failure',status:recorded?'recorded':'unknown',failure:flow?.failure?savedFields(flow.failure,['class','code','message','stage','auditId','failedAt']):null,scope:{taskId,runId,phase:state?.phase??null,taskState:flow?.taskState??null,candidateVersion:flow?.candidateVersion??null,current:flow?.current?savedFields(flow.current,['operationId','kind','role','contextKey','stepId','auditId','fixCycleId','status']):null},fullHistoryIncluded:false}};
  if(!recorded)issues.push({code:'MANAGED_RUN_FAILURE_NOT_RECORDED'});
 }
 else if(section==='result')data={...savedFields(state,['runStatus','phase','result','resultRef','finalTests','gateState','candidateSnapshotRef','completedParts']),currentSourceVerified:false};
 else if(section==='settings'){
  const parts=[...(state?.completedParts||[]),...(state?.partSnapshot?[state.partSnapshot]:[])];data={historical:page(parts.map(part=>({...savedFields(part,['partId','operationId','contractId','contextKey','role','generation','threadId','turnId','settingsRevision','settings','modelProfile','actualModelProfile','accessMode','toolProfile','promptVersions','completedAt','nativeTurnReceipts']),...(historicalSettings(part.settingsRevision)?{settingsReference:'settings-revision:'+part.settingsRevision,settingsSource:'immutable-task-settings-history'}:{})}))),future:{taskRevision:task.revision,settings:task.settingsBaseline,history:task.settingsHistory,accessMode:task.accessMode,accessGrantRef:task.accessGrantRef},providerModelConfirmed:false};
  if(parts.some(part=>!part.settings&&!historicalSettings(part.settingsRevision)))issues.push({code:'MANAGED_PART_SETTINGS_NOT_RECORDED'});
 }else if(section==='events'){
  invariant((target.projectId===undefined||target.projectId===context.projectId)&&task.taskId===taskId&&(!state||state.taskId===taskId&&state.runId===runId),'TARGET_MISMATCH','Native events belong to another task or run.');
  invariant(target.list===undefined||['timeline','workflow'].includes(target.list),'TARGET_MISMATCH','Unknown native events list.');
  const sourceLink=list=>({available:null,source:{kind:list==='timeline'?'native-status-timeline':'native-workflow-journal'},target:{projectId:context.projectId,ownerType:'smart-memory',nativeKind:'managed-task',ownerId:taskId,taskId,runId,section:'events',list},pageNotRequested:true});
  data={transitionJournal:state?await document('transitionJournal'):null,timeline:sourceLink('timeline'),workflowJournal:sourceLink('workflow')};
  if(target.list!=='workflow'){
   const timeline=await store.readTaskTimelineReadonly(context.sourceRoot,taskId,{runId,signal,cursor:target.cursor,limit:target.limit,kind:'status'});
   timelineRevision=timeline.sourceRevision;data.timeline=timeline;
   if(!timeline.coverage?.complete)issues.push(...(timeline.coverage?.issues??[{code:timeline.coverage?.code??'TIMELINE_STATUS_HISTORY_PARTIAL'}]).map(issue=>({...issue,source:'timeline'})));
  }
  if(target.list!=='timeline'){
   try{
    const workflow=await store.readTaskEventsReadonly(context.sourceRoot,taskId,{runId,signal,cursor:target.list==='workflow'?target.cursor??null:null,limit:target.limit});
    data.workflowJournal=workflow;workflowRevision=workflow.sourceRevision;
    issues.push(...(workflow.coverage?.issues??[]).map(issue=>({...issue,source:'workflowJournal'})));
   }catch(error){
    if(signal?.aborted||!['MANAGED_EVENT_JOURNAL_CORRUPT','MANAGED_EVENT_JOURNAL_PARTIAL_TAIL'].includes(error.code))throw error;
    const issue={code:error.code,reason:error.reason,...(Number.isSafeInteger(error.byteOffset)?{byteOffset:error.byteOffset}:{})};
    data.workflowJournal={available:false,taskId,runId,source:{kind:'native-workflow-journal'},items:null,cursor:null,total:null,sourceRevision:null,coverage:{complete:false,issues:[issue]}};
    issues.push({...issue,source:'workflowJournal'});
   }
  }
 }
 else if(section==='chats'){
  invariant(target.list===undefined||['channels','messages','activities'].includes(target.list),'TARGET_MISMATCH','Unknown native chats list.');
  invariant(target.list!=='activities'||target.channel!==undefined&&target.channel!=='dialogue','TARGET_MISMATCH','Activities require an owned worker channel.');
  if(target.list==='channels'||target.channel!==undefined&&target.channel!=='dialogue'){
   const selected=await require('./control-center-channels-readonly').readSavedChannels({snapshot,context,target,registry,liveRead:managedLiveReadonly});
   data=selected.data;timelineRevision=selected.revision;usageIdentity=selected.identity;issues.push(...selected.issues);
  }else{const messages=await store.readTaskTimelineReadonly(context.sourceRoot,taskId,{runId,signal,cursor:target.cursor,limit:target.limit,kind:'messages'});timelineRevision=messages.sourceRevision;data={dialogContextId:task.dialogContextId,workerContexts:state?.workerContexts??null,messages,scope:'task-dialogue-across-runs',fullWorkerHistoryIncluded:false};issues.push({code:'MANAGED_FULL_WORKER_TRANSCRIPT_NOT_RETAINED_IN_TIMELINE'});}
 }
 else if(section==='statistics'){
  invariant(usageForContext,'CENTER_SECTION_UNAVAILABLE','Native managed usage source is unavailable.');
  const parts=state?.completedParts||[],receipts=parts.flatMap(part=>Array.isArray(part.nativeTurnReceipts)?part.nativeTurnReceipts:[]),partThreads=parts.flatMap(part=>[part.threadId,...(part.nativeTurnReceipts||[]).map(receipt=>receipt.threadId)]),workerIds=Object.values(state?.workerContexts||{}).map(value=>value?.contextId),threadIds=[...new Set([task.dialogContextId,...workerIds,...partThreads].filter(value=>typeof value==='string'&&value))];
  const receiptIds=receipts.map(receipt=>JSON.stringify([receipt.threadId,receipt.turnId])),uniqueReceipts=receiptIds.length===new Set(receiptIds).size;
  const generations=new Set(parts.map(part=>part.generation)),tracked=uniqueReceipts&&state?.runStatus==='TERMINAL'&&state?.lightweightFlow?.taskState==='completed'&&state?.phase==='completed'&&!state.activeTurnId&&!state.pendingTransition&&parts.length>0&&parts.length===state.dispatchGeneration&&generations.size===parts.length&&parts.every(part=>part.usageCollectionVersion===1&&Number.isInteger(part.generation)&&part.generation>=1&&part.generation<=state.dispatchGeneration&&Array.isArray(part.nativeTurnReceipts)&&part.nativeTurnReceipts.length>0&&part.nativeTurnReceipts.length<=7&&part.nativeTurnReceipts.every(receipt=>typeof receipt.threadId==='string'&&receipt.threadId&&typeof receipt.turnId==='string'&&receipt.turnId));
  const executionThreads=[...new Set(receipts.map(receipt=>receipt.threadId))];
  for(const key of ['threadId','turnId'])if(target[key]!==undefined)invariant(typeof target[key]==='string'&&target[key]&&target[key].length<=250&&!/[\r\n\0]/u.test(target[key]),'TARGET_MISMATCH','Exact native managed turn is invalid.');
  const selectedThreads=target.threadId===undefined?undefined:[target.threadId];const saved=await usageForContext(context).readReadonly(context.sourceRoot,{...(selectedThreads?{threadIds:selectedThreads}:{}),taskBinding:{taskId,runId},signal}),bound=saved.records.filter(row=>row.taskId===taskId&&row.runId===runId&&(target.turnId===undefined||row.turnId===target.turnId));
  if(target.threadId!==undefined||target.turnId!==undefined){invariant(bound.length>0,'TARGET_MISMATCH','Exact native managed usage turn was not retained.');usageIdentity=savedFields(target,['threadId','turnId']);}
  usageRevision=savedRevision([selectedThreads,bound]);const knownReceiptIds=new Set(receiptIds),extraBound=bound.some(row=>!knownReceiptIds.has(JSON.stringify([row.threadId,row.turnId]))),exactScope=tracked&&!extraBound&&(target.threadId===undefined||executionThreads.includes(target.threadId)),expectedTurns=exactScope?receipts.filter(row=>(target.threadId===undefined||row.threadId===target.threadId)&&(target.turnId===undefined||row.turnId===target.turnId)).map(row=>({projectId:context.projectId,threadId:row.threadId,turnId:row.turnId})):bound.map(row=>({projectId:context.projectId,threadId:row.threadId,turnId:row.turnId})),samples=bound.filter(row=>row.usage?.counterBasis==='explicit-last').map(row=>({...row,projectId:context.projectId,source:'native-managed-bound-usage'}));
  data={completedParts:state?.completedParts?.length??null,usage:aggregateNativeTurnUsage({expectedTurns,samples,sourceComplete:exactScope&&saved.coverage.complete}),turns:savedPage(bound.map(row=>savedFields(row,['taskId','runId','threadId','turnId','modelId','reasoningEffort','startedAt','completedAt','status'])),target,savedRevision([sourceRevision,usageRevision,target.threadId??null,target.turnId??null])),scope:exactScope?'native-managed-execution-turns':'retained-exact-task-run-turns',executionHistory:{complete:exactScope,basis:'accepted-native-turn-receipts',preparationConversationIncluded:false},sourceCoverage:saved.coverage,spendTotal:null,providerModelConfirmed:false};if(!exactScope)issues.push({code:'MANAGED_FULL_TURN_USAGE_HISTORY_UNKNOWN'});if(!data.usage.coverage.complete)issues.push({code:'MANAGED_TURN_USAGE_INCOMPLETE'});
 }
 else throw Object.assign(new Error('Unknown managed section.'),{code:'CENTER_SECTION_UNAVAILABLE'});
 if(section==='materials'&&target.reference!==undefined&&data.document.value===null)issues.push({code:'MANAGED_MATERIAL_NOT_RETAINED'});
 if(section==='changes')issues.push({code:'MANAGED_FULL_MUTATION_HISTORY_NOT_CONNECTED'});
 for(const [name,value]of documents)invariant(savedRevision(value)===savedRevision(await store.readRunDocumentReadonly(context.sourceRoot,taskId,runId,name,{signal})),'CENTER_READ_CHANGED','Native managed document changed during section read.');
 invariant(sourceRevision===savedRevision(await store.getTaskReadonly(context.sourceRoot,taskId,options)),'CENTER_READ_CHANGED','Native managed source changed during section read.');
 const response={nativeAdmissionFingerprint:require('./runtime-contract').managedRunAdmissionFingerprint({projectId:context.projectId,sourceRoot:context.sourceRoot,taskId,runId}),projectId:context.projectId,nativeProjectId:task.projectId,ownerType:'smart-memory',nativeKind:'managed-task',ownerId:taskId,taskId,runId,...usageIdentity,...(target.reference!==undefined?{reference:target.reference}:{}),section,data,sourceRevision:documents.length||timelineRevision||workflowRevision||usageRevision?{owner:sourceRevision,...(timelineRevision?{timeline:timelineRevision}:{}),...(workflowRevision?{workflow:workflowRevision}:{}),...(usageRevision?{usage:usageRevision}:{}),documents:documents.map(([name,value])=>({name,projectionHash:savedRevision(value)}))}:sourceRevision,coverage:{complete:!issues.length,issues,source:'native-managed-task'}};
 if(section==='overview'){signal?.throwIfAborted();invariant(Buffer.byteLength(JSON.stringify(response))<=2*1024*1024,'CENTER_READ_LIMIT','Native overview exceeds its display budget.');}
 if(section==='checks'){signal?.throwIfAborted();invariant(Buffer.byteLength(JSON.stringify(response))<=2*1024*1024,'CENTER_READ_LIMIT','Native checks exceed their display budget.');}
 if(section==='chats'){signal?.throwIfAborted();invariant(Buffer.byteLength(JSON.stringify(response))<=2*1024*1024,'CENTER_READ_LIMIT','Native chats exceed their display budget.');}
 if(section==='events'){signal?.throwIfAborted();invariant(Buffer.byteLength(JSON.stringify(response))<=2*1024*1024,'CENTER_READ_LIMIT','Native events exceed their display budget.');}
 if(section==='errors'){signal?.throwIfAborted();invariant(Buffer.byteLength(JSON.stringify(response))<=2*1024*1024,'CENTER_READ_LIMIT','Native errors exceed their display budget.');}
 if(section==='settings'){signal?.throwIfAborted();invariant(Buffer.byteLength(JSON.stringify(response))<=2*1024*1024,'CENTER_READ_LIMIT','Native settings exceed their display budget.');}
 if(section==='materials'){signal?.throwIfAborted();invariant(Buffer.byteLength(JSON.stringify(response))<=2*1024*1024,'CENTER_READ_LIMIT','Native materials exceed their display budget.');}
 if(section==='changes'){signal?.throwIfAborted();invariant(Buffer.byteLength(JSON.stringify(response))<=2*1024*1024,'CENTER_READ_LIMIT','Native changes exceed their display budget.');}
 return response;
}
module.exports={readManagedSection};
