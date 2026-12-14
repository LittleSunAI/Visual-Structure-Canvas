'use strict';
const {invariant}=require('./errors');
const {savedRevision,savedFields,savedPage}=require('./control-center-read-utils');
const {descriptionInvocationFingerprint}=require('../code-map-description-queue');
const JOBS=new Set(['code-map-description','code-map-code-description']);
async function readCodeMapSection({service,operations,context,target}){
 const {signal,section}=target,historical=target.nativeKind==='code-map-operation';
 invariant(historical||target.nativeKind==='code-map-description','TARGET_MISMATCH','Exact native code map kind is required.');
 const snapshot=!historical?await service.descriptionSnapshotReadonly(context.sourceRoot,target.ownerId,target):null,load=async()=>historical?operations.getReadonly(context.sourceRoot,target.ownerId,{signal}):service.descriptionJobReadonly(context.sourceRoot,target.ownerId,{signal}),source=snapshot?snapshot.job:await load();
 invariant(source,'CENTER_DETAIL_UNAVAILABLE','Native code map job is absent or no longer retained.');
 const job=historical?source.record:source;
 invariant(!historical||job.owner==='auxiliary-llm'&&JOBS.has(job.ownerRef?.jobType),'TARGET_MISMATCH','Native activity is not a code map operation.');
 invariant(target.jobId===undefined||target.jobId===(historical?job.ownerRef.jobId:job.id),'TARGET_MISMATCH','Native code map job binding differs.');
 const linked=!historical&&job.operationId&&job.attemptId?await operations.getReadonly(context.sourceRoot,job.operationId,{signal}):null,bound=historical?job:linked?.record;
 if(!historical&&(job.operationId!==undefined||job.attemptId!==undefined))invariant(bound&&bound.owner==='auxiliary-llm'&&JOBS.has(bound.ownerRef?.jobType)&&bound.ownerRef.jobId===job.id&&bound.ownerRef.jobType===(job.mode==='code'?'code-map-code-description':'code-map-description')&&bound.operationId===job.operationId&&bound.attemptId===job.attemptId,'TARGET_MISMATCH','Saved Code Map operation reference belongs to another attempt.');
 invariant(target.operationId===undefined||target.operationId===bound?.operationId,'TARGET_MISMATCH','Native code map operation differs.');
 invariant(target.attemptId===undefined||target.attemptId===bound?.attemptId,'TARGET_MISMATCH','Native code map attempt is unavailable.');
 const fingerprint=bound?descriptionInvocationFingerprint(context.sourceRoot,{operationId:bound.operationId,attemptId:bound.attemptId,jobId:bound.ownerRef.jobId,jobType:bound.ownerRef.jobType}):null,sourceRevision=savedRevision([context.projectId,context.sourceRoot,target.ownerId,source,linked?.record??null]),issues=[],page=values=>savedPage(values??[],target,sourceRevision);let data,turnSource=null,outputSource=snapshot?.output??null,outputSnapshot=snapshot;
 if(target.reference!==undefined){invariant(section==='chats'&&bound,'TARGET_MISMATCH','Native turn reference requires its exact operation.');turnSource=await service.descriptionTurnsReadonly(context.sourceRoot,{projectId:context.projectId,jobId:bound.ownerRef.jobId,operationId:bound.operationId,attemptId:bound.attemptId},target);data={turnReceipt:turnSource.receipt,bytes:turnSource.bytes,sha256:turnSource.sha256};}
 else if(section==='overview')data={job,sourceKind:historical?'retained-activity':'latest-native-scope',request:null};
 else if(section==='work')data={scope:job.scope??null,phase:job.phase??job.stage??null,progress:job.metrics??job.measuredProgress??null,currentPath:job.activeItemPath??null,threadId:job.activeThreadId??job.correlation?.threadId??null};
 else if(section==='events')data={events:page(historical?source.events:[]),retainedOnly:true};
 else if(section==='errors')data={error:job.error??null,knownWait:job.knownWait??null,observability:job.observability??null,itemErrors:Array.isArray(job.metrics?.errors)?page(job.metrics.errors):null};
 else if(section==='result')data={nativeStatus:job.status??job.result??null,metrics:job.metrics??null,completedAt:job.completedAt??job.terminalAt??null,output:null};
 else if(section==='settings'){
  const profile=historical?null:savedFields(job,['modelId','reasoningEffort','mode','scope','includeChanged']);
  if(profile&&job.instructionSet){
   require('../code-map-description-instructions').resolve(job.instructionSet);
   profile.instructionLocale=job.instructionSet.locale;
   profile.instructionSetHash=job.instructionSet.hash;
  }
  data={historical:profile,future:null,futureSource:'native-ui-draft-not-recorded',providerModelConfirmed:false};
 }
 else if(section==='chats'){turnSource=bound?await service.descriptionTurnsReadonly(context.sourceRoot,{projectId:context.projectId,jobId:bound.ownerRef.jobId,operationId:bound.operationId,attemptId:bound.attemptId},target):null;data={threadId:job.activeThreadId??job.correlation?.threadId??null,messages:null,turns:turnSource};}
 else if(section==='checks')data={checks:null,currentSourceVerified:false};
 else if(section==='materials')data={scope:job.scope??null,items:null};
 else if(section==='changes')data={changedFiles:null};
 else if(section==='statistics')data={metrics:job.metrics??job.measuredProgress??null,usage:null,spendTotal:null};
 else throw Object.assign(new Error('Unknown code map section.'),{code:'CENTER_SECTION_UNAVAILABLE'});
 if(section==='materials'){
  if(historical)try{outputSnapshot=await service.descriptionSnapshotReadonly(context.sourceRoot,job.ownerRef.jobId,{...target,...(bound?{operationId:bound.operationId,attemptId:bound.attemptId}:{})});outputSource=outputSnapshot.output;}catch(error){if(signal?.aborted)throw error;issues.push({code:error.code||'CODE_MAP_CURRENT_OUTPUT_UNAVAILABLE'});}
  if(outputSource){data.currentDescriptions=outputSource;issues.push({code:'CODE_MAP_CURRENT_OUTPUT_NOT_HISTORICAL_OR_VERIFIED'});}
 }
 if(outputSnapshot)await service.assertDescriptionSnapshotReadonly(context.sourceRoot,outputSnapshot.proof);
 // Latest scope metadata and retained activity are not full task input/output,
 // immutable accepted output or independent verification evidence.
 if(!['work','errors'].includes(section)&&!(historical&&section==='events'))issues.push({code:'CODE_MAP_EXACT_'+section.toUpperCase()+'_DETAIL_NOT_RECORDED'});
 invariant(sourceRevision===savedRevision([context.projectId,context.sourceRoot,target.ownerId,snapshot?snapshot.job:await load(),linked?(await operations.getReadonly(context.sourceRoot,job.operationId,{signal}))?.record??null:null]),'CENTER_READ_CHANGED','Native code map job or its saved operation changed during section read.');
 signal?.throwIfAborted();
 return {projectId:context.projectId,nativeProjectId:context.projectId,ownerType:'code-map',nativeKind:target.nativeKind,ownerId:target.ownerId,...(bound?{operationId:bound.operationId,jobId:bound.ownerRef.jobId,attemptId:bound.attemptId,nativeAdmissionFingerprint:fingerprint}:{jobId:job.id}),...(target.reference!==undefined?{reference:target.reference}:{}),section,data,sourceRevision:turnSource?savedRevision([sourceRevision,turnSource.sourceRevision]):sourceRevision,coverage:{complete:!issues.length,issues,source:historical?'native-code-map-activity':'native-code-map-description'}};
}
module.exports={readCodeMapSection};
