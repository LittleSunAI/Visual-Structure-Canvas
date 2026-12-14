'use strict';
const crypto=require('node:crypto');
const {invariant}=require('../multi-project/errors');
const {aggregateNativeTurnUsage}=require('../multi-project/control-center-usage');
const {ROLES}=require('./task-store');
const {isCurrent}=require('./job-scope');
const hash=value=>'sha256:'+crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const pick=(value,keys)=>Object.fromEntries(keys.filter(key=>value?.[key]!==undefined).map(key=>[key,value[key]]));
const jobView=job=>pick(job,['id','role','text','materialIds','scope','parentJobId','questionId','source','eventId','status','createdAt','updatedAt','threadId','turnId','amendments','documents','result','resultCurrent','evidence','modelId','reasoningEffort','error','errorCode','errorDetail']);

// Native saved UI-design data only. Does not create runtime/canvas, run jobs,
// reconcile Workflow children or treat saved running status as liveness.
async function readUiTaskSection({store,context,target,usageForContext,linkedWorkflowReadonly=null,linkedExecutionReadonly=null}){
 invariant(target.nativeKind==='ui-task'&&(target.taskId===undefined||target.taskId===target.ownerId),'TARGET_MISMATCH','Exact UI task identity is required.');
 const {signal,section}=target,state=await store.readReadonly(target.ownerId,{signal}),sourceRevision=hash(state),issues=[];
 invariant(!target.nativeProjectId||target.nativeProjectId===context.projectId,'TARGET_MISMATCH','UI task belongs to another native project.');
 const job=target.jobId===undefined?null:state.jobs.find(item=>item.id===target.jobId);
 invariant(target.jobId===undefined||job,'TARGET_MISMATCH','Selected UI job is unavailable.');
 if(state.recoveryWarning)issues.push({code:'UI_TASK_BACKUP_SNAPSHOT'});
 const linkedSection=['checks','changes','result'].includes(section),windowSize=section==='checks'?Math.max(state.jobs.filter(item=>item.role==='reviewer').length,(state.implementationHandoffs||[]).length):section==='result'?Math.max((state.demonstrations||[]).length,(state.implementationHandoffs||[]).length):null;
 const page=values=>{
  const requestedLimit=target.limit??30,limit=linkedSection&&(state.implementationHandoffs||[]).some(h=>h.native)?Math.min(requestedLimit,3):requestedLimit,cursor=target.cursor??null;
  invariant(Array.isArray(values)&&Number.isSafeInteger(requestedLimit)&&requestedLimit>0&&requestedLimit<=100,'CENTER_READ_LIMIT','Invalid UI source page.');
  invariant(cursor===null||typeof cursor==='object'&&cursor.sourceRevision===sourceRevision&&cursor.section===section&&cursor.channel===(target.channel??null)&&cursor.list===(target.list??null)&&cursor.jobId===(target.jobId??null)&&Number.isSafeInteger(cursor.offset)&&cursor.offset>=0&&cursor.offset<(windowSize??values.length),'CENTER_READ_CHANGED','UI source page changed.');
  const offset=cursor?.offset??0;return {items:values.slice(offset,offset+limit),cursor:offset+limit<values.length?{sourceRevision,section,channel:target.channel??null,list:target.list??null,jobId:target.jobId??null,offset:offset+limit}:null,total:values.length};
 };
 let data,executionChildren=null;
 if(target.reference!==undefined){invariant(section==='materials'&&typeof target.reference==='string','TARGET_MISMATCH','Native UI material opening needs its exact reference.');data={material:target.reference.startsWith('preview:')?await store.readWorkingPreviewReadonly(state.taskId,target.reference.slice(8),{signal,snapshot:state}):await store.readMaterialReadonly(state.taskId,target.reference,{signal,snapshot:state})};if(!data.material.coverage.complete)issues.push({code:data.material.coverage.code});}
 else if(section==='overview')data={title:state.title,createdAt:state.createdAt??null,updatedAt:state.updatedAt??null,phase:state.phase,hold:state.hold,assistantGates:state.assistantGates||[],firstRetainedUserMessage:state.chats?.advisor?.messages?.find(message=>message.role==='user')??null,roleCounts:Object.fromEntries(ROLES.map(role=>[role,state.jobs.filter(item=>item.role===role).length])),request:job?{jobId:job.id,text:job.text,scope:job.scope??null,materialIds:job.materialIds??[]}:null,documents:state.documents??null,plan:state.plan??null,questions:state.questions??null,implementation:state.implementation??null};
 else if(section==='work'){
  // Same saved delegation predicate used by runtime.recover to avoid replaying
  // an addressed return. Display only: keep the original status and receipt.
  const lastByRole=new Map(),indices=new Map(),delegatedParents=new Set();
  state.jobs.forEach((item,index)=>{lastByRole.set(item.role,index);indices.set(item.id,index);if(item.parentJobId&&item.role!=='advisor')delegatedParents.add(item.parentJobId);});
  const rows=(job?[job]:state.jobs).map(item=>({...jobView(item),savedDelegation:!item.cancelRequested&&item.status==='waiting'&&item.result?.outcome==='wait'&&!item.errorCode&&(delegatedParents.has(item.id)||lastByRole.get(item.role)>indices.get(item.id))}));
  data={plan:state.plan??null,screens:state.screens??null,jobs:page(rows),implementationHandoffs:state.implementationHandoffs??null};
 }
 else if(section==='chats'){
  invariant(ROLES.includes(target.channel),'TARGET_MISMATCH','Select an existing native UI role channel.');const channel=state.chats?.[target.channel];
  invariant(channel&&Array.isArray(channel.messages),'CENTER_SECTION_UNAVAILABLE','Saved native UI channel is unavailable.');
  data={channel:target.channel,scope:'task-role',threadId:channel.threadId??null,...page(channel.messages)};
 }else if(section==='checks')data={reviewJobs:page(state.jobs.filter(item=>item.role==='reviewer').map(item=>{
  const subjectCurrent=item.scope?isCurrent(state,item.scope):null,issuesPresent=item.result?.issues!==undefined&&(!Array.isArray(item.result.issues)||item.result.issues.length>0);
  const currentVerdict=subjectCurrent===false||item.resultCurrent===false?'stale':subjectCurrent===true&&item.status==='complete'&&item.result?.outcome==='complete'&&item.result?.verdict==='pass'&&!issuesPresent?'pass':item.result?.verdict==='revise'?'revise':'unverified';
  return {...jobView(item),subjectCurrent,currentVerdict};
 })),criteria:state.settings?.criteria??null,reviewPolicy:state.settings?.review??null,independentPostSource:'linked-native-workflow',independentPostAvailable:false};
 else if(section==='materials'){
  const list=target.list??'materials';invariant(['materials','previews'].includes(list),'TARGET_MISMATCH','Unknown native UI material list.');
  data={list,materials:list==='materials'?page(state.materials):null,workingPreviews:list==='previews'?page((state.workingPreviews||[]).map(preview=>({...preview,reference:'preview:'+preview.id}))):null,counts:{materials:state.materials.length,previews:(state.workingPreviews||[]).length},screens:state.screens??null,currentAssembly:state.currentAssembly??null,themes:state.themes??null};
 }
 else if(section==='errors')data={jobs:page(state.jobs.filter(item=>item.error||item.errorCode||item.result?.outcome==='error').map(jobView)),recoveryWarning:state.recoveryWarning??null};
 else if(section==='events'){
  invariant(state.jobs.length<=5000&&new Set(state.jobs.map(item=>item.id)).size===state.jobs.length,'CENTER_READ_LIMIT','UI job fact identities are ambiguous or exceed their bound.');
  const facts=[],time=value=>typeof value==='string'&&Number.isFinite(Date.parse(value)),jobs=job?[job]:state.jobs;
  for(const item of jobs){
   if(time(item.createdAt))facts.push({eventId:'ui-job:'+item.id+':created',type:'ui-job-created',at:item.createdAt,jobId:item.id,role:item.role,source:'native-ui-job-metadata'});
   else issues.push({code:'UI_JOB_CREATED_TIME_NOT_RECORDED',jobId:item.id});
   if(item.evidence?.recordedAt){
    if(time(item.evidence.recordedAt)&&item.threadId&&item.turnId&&item.evidence.threadId===item.threadId&&item.evidence.turnId===item.turnId)facts.push({eventId:'ui-job:'+item.id+':result:'+item.turnId,type:'ui-role-result-recorded',at:item.evidence.recordedAt,jobId:item.id,role:item.role,threadId:item.threadId,turnId:item.turnId,source:'native-ui-job-result'});
    else issues.push({code:'UI_RESULT_EVENT_BINDING_UNCONFIRMED',jobId:item.id});
   }
  }
  const receipts=job?[]:state.receipts||[],combined=[...receipts,...facts].sort((a,b)=>String(a.at??a.createdAt??'').localeCompare(String(b.at??b.createdAt??''))||String(a.eventId??a.id??'').localeCompare(String(b.eventId??b.id??''))),paged=page(combined),byId=new Map(jobs.map(item=>[item.id,item]));
  data={receipts:{...paged,source:{kind:'native-ui-saved-receipts-and-job-facts'},items:paged.items.map(item=>{if(item.type!=='ui-role-result-recorded')return item;const result=byId.get(item.jobId)?.result;return {...item,resultOutcome:result?.outcome??null,resultSummary:typeof result?.summary==='string'?result.summary.slice(0,2000):null,resultSummaryTruncated:typeof result?.summary==='string'&&result.summary.length>2000};})},source:'saved-ui-receipts-and-job-facts',fullLifecycleHistory:false};issues.push({code:'UI_LIFECYCLE_HISTORY_NOT_RECORDED'});
 }else if(section==='changes'){
  data={implementation:state.implementation??null,handoffs:state.implementationHandoffs??null,changedFiles:null,source:'linked-native-workflow-required'};issues.push({code:'UI_CHANGE_RECEIPTS_REQUIRE_LINKED_RUN'});
 }else if(section==='result')data={phase:state.phase,currentAssembly:state.currentAssembly??null,demonstrations:page(state.demonstrations||[]),implementation:state.implementation??null,handoffs:state.implementationHandoffs??null,independentPostAvailable:false};
 else if(section==='settings'){
  const instructionBindingKnown=Boolean(job?.threadId&&job.turnId&&job.evidence?.threadId===job.threadId&&job.evidence?.turnId===job.turnId);
  const settingsBindingKnown=Boolean(job?.threadId&&job.turnId&&job.settingsSnapshot?.settings&&job.settingsSnapshot.threadId===job.threadId&&job.settingsSnapshot.turnId===job.turnId);
  data={future:state.settings??null,historical:settingsBindingKnown?{jobId:job.id,...job.settingsSnapshot}:null,historicalJobs:page((job?[job]:state.jobs).map(item=>{
   const exact=Boolean(item.threadId&&item.turnId&&item.evidence?.threadId===item.threadId&&item.evidence?.turnId===item.turnId),snapshot=Boolean(item.threadId&&item.turnId&&item.settingsSnapshot?.threadId===item.threadId&&item.settingsSnapshot?.turnId===item.turnId&&item.settingsSnapshot?.settings);
   return {jobId:item.id,role:item.role,threadId:item.threadId??null,turnId:item.turnId??null,scope:item.scope??null,createdAt:item.createdAt??null,receiptReportedProfile:pick(item,['modelId','reasoningEffort']),settingsSnapshot:snapshot?item.settingsSnapshot:null,instructionDelivery:exact?item.evidence.instructionDelivery??null:null,instructionBindingKnown:exact,providerModelConfirmed:false};
  })),job:job?{jobId:job.id,scope:job.scope??null,receiptReportedProfile:pick(job,['modelId','reasoningEffort']),instructionDelivery:job.evidence?.instructionDelivery??null,instructionBindingKnown}:null,providerModelConfirmed:false};if(!settingsBindingKnown)issues.push({code:'UI_HISTORICAL_SETTINGS_SNAPSHOT_UNAVAILABLE'});if(job&&(!instructionBindingKnown||!job.evidence.instructionDelivery))issues.push({code:'UI_EXACT_INSTRUCTION_DELIVERY_UNAVAILABLE'});
 }else if(section==='statistics'){
  invariant(usageForContext,'CENTER_SECTION_UNAVAILABLE','Native usage owner is unavailable.');
  const selectedJobs=job?[job]:state.jobs,expectedTurns=selectedJobs.filter(item=>item.threadId&&item.turnId).map(item=>({projectId:context.projectId,threadId:item.threadId,turnId:item.turnId})),threadIds=[...new Set(expectedTurns.map(item=>item.threadId))];
  invariant(threadIds.length<=100,'CENTER_READ_LIMIT','UI usage thread page exceeds its budget.');
  const saved=threadIds.length?await usageForContext(context).readReadonly(context.sourceRoot,{threadIds,signal}):{records:[],coverage:{complete:false,code:'UI_TURNS_NOT_RECORDED'}};
  const samples=saved.records.filter(item=>item.usage?.last&&item.usage.counterBasis==='explicit-last').map(item=>({...item,projectId:context.projectId,source:'native-usage-statistics-last'}));
  for(const item of selectedJobs)if(item.threadId&&item.turnId&&item.evidence?.threadId===item.threadId&&item.evidence.turnId===item.turnId&&item.evidence.usage?.counterBasis==='explicit-last')samples.push({projectId:context.projectId,threadId:item.threadId,turnId:item.turnId,usage:item.evidence.usage,recordedAt:item.evidence.recordedAt,source:'native-ui-job-result'});
  data={usage:aggregateNativeTurnUsage({expectedTurns,samples,sourceComplete:false}),turnIdentityCoverage:'latest-retained-turn-per-job',sourceCoverage:saved.coverage,spendTotal:null,accountLimitShare:null};issues.push({code:'UI_FULL_TURN_HISTORY_UNAVAILABLE'});
  invariant(sourceRevision===hash(await store.readReadonly(target.ownerId,{signal})),'CENTER_READ_CHANGED','UI task changed during usage read.');
 }else throw Object.assign(new Error('Unknown UI task section.'),{code:'CENTER_SECTION_UNAVAILABLE'});
 if(['checks','changes','result'].includes(section)){
  const selected=page(state.implementationHandoffs||[]),items=[];
  for(const handoff of selected.items){
   if(!handoff.native||handoff.status==='historical'){items.push(handoff);continue;}
   try{invariant(linkedWorkflowReadonly,'UI_LINKED_RUN_UNAVAILABLE','Linked native readonly owner is unavailable.');items.push({...handoff,linkedRun:await linkedWorkflowReadonly({state,handoff})});}
   catch(error){if(signal?.aborted||['CENTER_READ_CHANGED','CENTER_READ_LIMIT','READ_LIMIT','READ_SOURCE_CHANGED'].includes(error.code))throw error;const code=error.code||'UI_LINKED_RUN_UNAVAILABLE';items.push({...handoff,linkedRun:{identityAndParentVerified:false,code}});issues.push({code:'UI_LINKED_RUN_UNCONFIRMED',handoffId:handoff.handoffId,reason:code});}
  }
  data.handoffs={...selected,items};
  data.independentPostAvailable=items.some(handoff=>handoff.linkedRun?.identityAndParentVerified===true&&handoff.linkedRun.post!=null);
  invariant(sourceRevision===hash(await store.readReadonly(target.ownerId,{signal})),'CENTER_READ_CHANGED','UI task changed during linked native read.');
 }
 if(['overview','settings'].includes(section)&&linkedExecutionReadonly){executionChildren=await linkedExecutionReadonly({state});issues.push(...executionChildren.coverage.issues);invariant(sourceRevision===hash(await store.readReadonly(target.ownerId,{signal})),'CENTER_READ_CHANGED','UI parent changed during child activity proof.');}
 return {projectId:context.projectId,nativeProjectId:context.projectId,ownerType:'ui-design',nativeKind:'ui-task',ownerId:state.taskId,taskId:state.taskId,...(job?{jobId:job.id,threadId:job.threadId??null,turnId:job.turnId??null}:{}),...(target.reference!==undefined?{reference:target.reference}:{}),...(executionChildren?{executionChildTargets:executionChildren.targets,executionChildCoverage:executionChildren.coverage}:{}),executionOwnerIds:state.jobs.filter(item=>typeof item.id==='string').map(item=>'ui-design:'+item.id),section,data,sourceRevision:target.reference!==undefined?{owner:sourceRevision,material:data.material.sourceRevision}:sourceRevision,coverage:{complete:!issues.length,issues,source:'native-ui-task'}};
}
module.exports={readUiTaskSection};

