'use strict';
const {invariant}=require('../multi-project/errors');
const {savedRevision,savedFields,savedPage}=require('../multi-project/control-center-read-utils');
const {aggregateNativeTurnUsage}=require('../multi-project/control-center-usage');
const loggingPresentation=require('./summary-presentation');

function withErrorCaption(turn){
 const caption=loggingPresentation.errorCaption(turn.lastError);
 return caption?{...turn,lastErrorCaption:caption}:turn;
}

async function readLoggingSection({service,context,target}){
 const {section,signal}=target,operationId=target.operationId??target.ownerId;
 invariant(target.nativeKind==='logging-operation'&&target.ownerId===operationId,'TARGET_MISMATCH','Exact logging operation is required.');
 const state=await service.operationReadonly(context.projectId,operationId,{signal});invariant(state,'CENTER_DETAIL_UNAVAILABLE','Native logging operation is unavailable.');
 const sourceRevision=savedRevision(state),issues=[],page=values=>savedPage(values,target,sourceRevision),turns=[],seen=new Map();
 for(const [role,current]of Object.entries(['chats','errors','statistics'].includes(section)||target.attemptId!==undefined?state.modelTurns||{}:{}))for(const turn of [...current.history||[],current]){
  invariant(turn&&typeof turn.attemptId==='string'&&turn.attemptId,'CENTER_PROVIDER_INVALID','Native logging attempt identity is missing.');
  const key=JSON.stringify([role,turn.attemptId]),row={role,...savedFields(turn,['attemptId','inputHash','instructionSetHash','threadId','turnId','status','startedAt','completedAt','model','reasoningEffort','profileSource','instructionDelivery','requestText','rawText','messages','activities','output','lastError','usage'])};const request=require('./model-contract').capturedAdvisorRequest(row,state.chat||[],{instructionSet:state.instructionSet});if(request)row.request=request;if(seen.has(key)){invariant(seen.get(key)===savedRevision(row),'CENTER_PROVIDER_INVALID','Native logging attempt has conflicting saved versions.');continue;}seen.set(key,savedRevision(row));turns.push(row);
 }
 const matches=target.attemptId===undefined?[]:turns.filter(turn=>turn.attemptId===target.attemptId&&(target.channel===undefined||turn.role===target.channel));invariant(target.attemptId===undefined||matches.length===1,'TARGET_MISMATCH','Native logging attempt needs an unambiguous role.');const selected=matches[0]??null;
 invariant(target.attemptId===undefined||selected,'TARGET_MISMATCH','Exact native logging attempt is unavailable.');
 if(target.threadId!==undefined||target.turnId!==undefined)invariant(selected&&(target.threadId===undefined||selected.threadId===target.threadId)&&(target.turnId===undefined||selected.turnId===target.turnId),'TARGET_MISMATCH','Logging turn belongs to another attempt.');
 let data,future=null,runtimeProfile,history;
 const planSummary=()=>state.plan?{revision:state.plan.revision??null,...Object.fromEntries(['points','ready','rejected','other'].map(key=>[key,Array.isArray(state.plan.candidates)?state.plan.candidates.filter(p=>key==='points'||key==='ready'&&p.status==='READY'||key==='rejected'&&p.status==='REJECTED'||key==='other'&&!['READY','REJECTED'].includes(p.status)).length:null])),...Object.fromEntries(['skipped','unsupported','modelUnsupported'].map(key=>[key,Array.isArray(state.plan[key])?state.plan[key].length:null]))}:null;
 if(['work','materials','result'].includes(section)&&state.plan&&!Array.isArray(state.plan.candidates))issues.push({code:'LOGGING_PLAN_POINTS_UNAVAILABLE'});
 invariant(target.reference===undefined||section==='changes','TARGET_MISMATCH','Native file reference requires the Changes section.');
 if(section==='overview')data={summaryPresentation:require('./summary-presentation').read(state),...savedFields(state,['status','phase','stage','summary','createdAt','updatedAt','completedAt','progress','settings','pauseRequested','stopRequested','lastError']),channels:[{id:'discussion',recorded:Array.isArray(state.chat)},...Object.keys(state.modelTurns||{}).map(id=>({id,recorded:true}))]};
 else if(section==='work')data={...savedFields(state,['status','phase','stage','progress','rollback']),planSummary:planSummary(),points:Array.isArray(state.plan?.candidates)?savedPage(state.plan.candidates,target,sourceRevision):null,roles:(selected?[selected]:Object.entries(state.modelTurns||{}).map(([role,t])=>({...t,role}))).map(t=>savedFields(t,['role','attemptId','threadId','turnId','status','model','reasoningEffort','profileSource','startedAt','completedAt'])),planReview:require('./check-subject').projectLoggingCheck(state,'loggingPlanReviewer'),verification:require('./check-subject').projectLoggingCheck(state,'loggingVerifier')};
 else if(section==='checks'){const {projectLoggingCheck}=require('./check-subject'),planReview=projectLoggingCheck(state,'loggingPlanReviewer'),verification=projectLoggingCheck(state,'loggingVerifier');for(const record of [planReview,verification])if(record&&(!record.subjectBound||record.subject.matchesSavedRecord!==true))issues.push({code:record.subjectBound?'LOGGING_CHECK_SUBJECT_STALE':'LOGGING_CHECK_SUBJECT_UNAVAILABLE'});data={planReview,verification,verificationRetry:state.verificationRetry??null,recordedSubject:state.receipt??null,currentFilesVerified:false};}
 else if(section==='chats'){
  if(target.channel==='discussion')data={channel:'discussion',scope:'operation',messages:page(state.chat||[])};
  else{invariant(typeof target.channel==='string'&&Object.hasOwn(state.modelTurns||{},target.channel),'TARGET_MISMATCH','Select an existing logging role channel.');data={channel:target.channel,scope:'operation-role',attempts:page((selected?[selected]:turns.filter(turn=>turn.role===target.channel)).map(withErrorCaption))};}
 }else if(section==='materials')data={settingsScope:savedFields(state.settings,['scopeKind','includePaths','excludePaths']),inventory:state.inventory?{...savedFields(state.inventory,['inspected','unsupported']),files:page(state.inventory.files||[])}:null,planSummary:planSummary()};
 else if(section==='errors')data={lastError:state.lastError??null,lastErrorCaption:loggingPresentation.errorCaption(state.lastError),attempts:page(turns.filter(turn=>turn.lastError).map(withErrorCaption))};
 else if(section==='changes'){
  if(target.reference!==undefined)data={file:await service.fileVersionReadonly(context.projectId,operationId,target)};
  else{history=await service.historyReadonly(context.projectId,operationId,{signal});issues.push(...history.coverage.issues,{code:'LOGGING_ONLY_LATEST_ACTION_JOURNALS_AVAILABLE'});data={...savedFields(state,['receipt','rollback']),verification:require('./check-subject').projectLoggingCheck(state,'loggingVerifier'),actions:history.actions,files:savedPage(history.files,target,savedRevision([sourceRevision,history.sourceRevision])),actionJournalsConnected:true,fullActionHistoryConnected:false,readAuditCollected:false,currentFilesVerified:false};}
 }
 else if(section==='events'){
  let productEvents=null;try{productEvents=await service.eventsReadonly(context.projectId,operationId,{sourceRevision,limit:target.limit,cursor:target.cursor,signal});issues.push(...productEvents.coverage.issues);}catch(error){if(signal?.aborted||['CENTER_READ_CHANGED','CENTER_READ_LIMIT'].includes(error.code))throw error;issues.push({code:error.code||'LOGGING_PRODUCT_EVENTS_UNAVAILABLE'});}
  try{runtimeProfile=await service.runtimeProfileReadonly(context.projectId,{signal});}catch(error){if(signal?.aborted)throw error;issues.push({code:error.code||'LOGGING_RUNTIME_PROFILE_UNAVAILABLE'});}
  data={productEvents,runtimeProfile:runtimeProfile??null,runtimeProfileScope:'current-project-runtime',fullLifecycleHistory:false};issues.push({code:'LOGGING_FULL_LIFECYCLE_HISTORY_NOT_CONNECTED'});
 }
 else if(section==='result')data={summaryPresentation:require('./summary-presentation').read(state),...savedFields(state,['status','summary','rollback','completedAt','lastError']),planSummary:planSummary(),installation:state.receipt?savedFields(state.receipt,['installed','manifestRevision','files','changes','baseline','checks']):null,verification:require('./check-subject').projectLoggingCheck(state,'loggingVerifier'),userAcceptanceRecorded:false,currentFilesVerified:false};
 else if(section==='settings'){
  if(target.list==='runtime-profile'){
   runtimeProfile=await service.runtimeProfileReadonly(context.projectId,{signal});
   if(!runtimeProfile){issues.push({code:'LOGGING_RUNTIME_PROFILE_UNAVAILABLE'});data={scope:'current-project-runtime-profile',runtimeProfile:null,policies:null};}
   else{const p=runtimeProfile,selectedPoints=new Map((state.plan?.candidates||[]).map(point=>[point.pointId,point])),installed=[...new Set(state.receipt?.pendingPointIds||[])].filter(id=>selectedPoints.has(id)),policies=[...new Set([...p.categories,...Object.keys(p.perCategory||{})])].sort().map(id=>({kind:'category',id,enabled:p.categories.includes(id),level:p.perCategory?.[id]??p.activeLevel,levelSource:Object.hasOwn(p.perCategory||{},id)?'explicit-category':'project-level'}));
    for(const id of installed){const point=selectedPoints.get(id);policies.push({kind:'point',id,name:point.name,path:point.path,line:point.line,rule:p.pointRules?.[id]??'all',ruleSource:Object.hasOwn(p.pointRules||{},id)?'explicit-point':'native-default-all'});}
    for(const [id,value]of Object.entries(p.runtimeLimits||{}))policies.push({kind:'limit',id,value});
    data={scope:'current-project-runtime-profile',runtimeProfile:savedFields(p,['schemaVersion','enabled','activeLevel','categories','maxPerMinute','updatedAt']),installedPointCount:installed.length,policies:savedPage(policies,target,savedRevision([sourceRevision,p]))};
   }
  }else{
  invariant(target.list===undefined,'TARGET_MISMATCH','Unknown Logging settings list.');
  try{future=await service.preferencesReadonly(context.projectId,{signal});}catch(error){if(signal?.aborted)throw error;issues.push({code:error.code||'LOGGING_FUTURE_PREFERENCES_UNAVAILABLE'});}
  data={scope:'saved-operation',settings:state.settings??null,selectedAttempt:selected?savedFields(selected,['attemptId','model','reasoningEffort','profileSource','instructionDelivery','inputHash']):null,providerModelConfirmed:false,futureDefaults:future};
  }
 }
 else if(section==='statistics'){
  invariant(target.channel===undefined||Object.hasOwn(state.modelTurns||{},target.channel),'TARGET_MISMATCH','Select a recorded native logging role.');
  const scoped=(selected?[selected]:turns).filter(turn=>target.channel===undefined||turn.role===target.channel),bound=scoped.filter(turn=>turn.threadId&&turn.turnId),expectedTurns=bound.map(turn=>({projectId:context.projectId,threadId:turn.threadId,turnId:turn.turnId})),samples=bound.filter(turn=>turn.usage?.counterBasis==='explicit-last'||turn.usage?.last&&turn.usage.counterBasis===undefined).map(turn=>({...turn,projectId:context.projectId,source:'native-logging-attempt'}));
  data={attemptCount:scoped.length,attempts:page(scoped.map(turn=>savedFields(turn,['role','attemptId','threadId','turnId','startedAt','completedAt','model','reasoningEffort','profileSource']))),usage:aggregateNativeTurnUsage({expectedTurns,samples,sourceComplete:false}),spendTotal:null,fullHistoryKnown:false,providerModelConfirmed:false};issues.push({code:'LOGGING_FULL_TURN_USAGE_HISTORY_UNKNOWN'});
 }
 else throw Object.assign(new Error('Unknown native logging section.'),{code:'CENTER_SECTION_UNAVAILABLE'});
 if(future)invariant(savedRevision(future)===savedRevision(await service.preferencesReadonly(context.projectId,{signal})),'CENTER_READ_CHANGED','Native future preferences changed during read.');
 if(runtimeProfile!==undefined)invariant(savedRevision(runtimeProfile)===savedRevision(await service.runtimeProfileReadonly(context.projectId,{signal})),'CENTER_READ_CHANGED','Native runtime profile changed during event read.');
 if(history)invariant(history.sourceRevision===(await service.historyReadonly(context.projectId,operationId,{signal})).sourceRevision,'CENTER_READ_CHANGED','Native file action history changed during read.');
 invariant(sourceRevision===savedRevision(await service.operationReadonly(context.projectId,operationId,{signal})),'CENTER_READ_CHANGED','Native logging operation changed during section read.');
 return {projectId:context.projectId,nativeProjectId:context.projectId,ownerType:'project-logging',nativeKind:'logging-operation',ownerId:operationId,operationId,...(selected?{attemptId:selected.attemptId,threadId:selected.threadId??null,turnId:selected.turnId??null}:{}),...(target.reference!==undefined?{reference:target.reference}:{}),section,data,sourceRevision:section==='events'||runtimeProfile!==undefined?savedRevision([sourceRevision,data.productEvents?.sourceRevision,runtimeProfile]):history?savedRevision([sourceRevision,history.sourceRevision]):future?savedRevision([sourceRevision,future]):sourceRevision,coverage:{complete:!issues.length,issues,source:'native-logging-operation'}};
}
module.exports={readLoggingSection};
