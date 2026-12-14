'use strict';
const {invariant}=require('./errors'),{savedFields}=require('./control-center-read-utils');
const {createNativeTargetMatcher}=require('./execution-records');
// Display aliases come from an already owner-validated section, never from a
// renderer-supplied job/claim. They grant no command or resource authority.
function sectionExecutionTargets(value){
 const projectId=value.nativeProjectId??value.projectId,ref=(ownerType,ownerId)=>ownerId?{projectId,ownerType,ownerId}:null;let targets;
 switch(value.nativeKind){
  case 'ordinary-library-cleanup':targets=value.workspaceId&&value.operationId?[{...ref('auxiliary',value.ownerId),nativeRef:{workspaceId:value.workspaceId,operationId:value.operationId}}]:[];break;
  case 'autotest-role-history':targets=[];break;
  case 'autotest-run':targets=[{...ref('project-autotests',value.ownerId),...(value.attemptId?{nativeRef:{runId:value.runId??value.ownerId,operationId:value.attemptId}}:{})}];break;
  case 'managed-task':targets=value.nativeAdmissionFingerprint?[{...ref('smart-memory',value.ownerId),commandFingerprint:value.nativeAdmissionFingerprint}]:[];break;
  case 'workflow-task':targets=[ref('project-workflow',value.runId)];break;
  case 'ui-task':targets=[ref('ui-design',value.ownerId),...(value.executionOwnerIds||[]).map(id=>ref('ui-design',id)),...(value.executionChildTargets||[]).filter(child=>child.projectId===projectId&&child.ownerType==='project-workflow'&&typeof child.ownerId==='string'&&child.ownerId).map(child=>ref('project-workflow',child.ownerId))];break;
  case 'content-task':targets=[ref('project-content',value.operationId),...(value.executionChildTargets||[]).filter(child=>child.projectId===projectId&&child.ownerType==='project-workflow'&&typeof child.ownerId==='string'&&child.ownerId).map(child=>ref('project-workflow',child.ownerId))];break;
  case 'testing-task':targets=value.operationId&&value.nativeInvocationOwnerId?[{...ref('experimental-testing',value.nativeInvocationOwnerId),nativeRef:{operationId:value.operationId,taskId:value.taskId??value.ownerId}}]:[ref('experimental-testing',value.ownerId),ref('experimental-testing','advisor:'+value.ownerId)];break;
  case 'testing-preparation':targets=value.operationId&&value.nativeInvocationOwnerId==='preparation:'+projectId?[{...ref('experimental-testing',value.nativeInvocationOwnerId),nativeRef:{operationId:value.operationId}}]:[];break;
  case 'plan-chain':targets=value.planId&&value.workspaceId&&value.operationId?[{...ref('idea-architect','plan:'+value.planId),nativeRef:{workspaceId:value.workspaceId,operationId:value.operationId,planWorkspaceId:value.planId}}]:[];break;
  // Stage messages are admitted under the native workspace owner. PLAN and
  // separate operations retain their own distinct owners; no prefix inference.
  case 'idea-workspace':targets=[ref('idea-architect',value.workspaceId??value.ownerId)];break;
  case 'legacy-map-session':targets=[];break;
  case 'code-map-operation':case 'code-map-description':targets=value.nativeAdmissionFingerprint?[{...ref('auxiliary',value.jobId),commandFingerprint:value.nativeAdmissionFingerprint}]:[];break;
  case 'authored-map-session':targets=[ref('implementation-map','implementation-map:'+value.sessionId)];break;
  default:targets=[ref(value.ownerType,value.ownerId)];
 }
 return targets.filter(Boolean);
}
const key=ref=>JSON.stringify([ref.projectId,ref.ownerType,ref.ownerId]);
function nativeExecutionView({projectId,targets,queueSnapshot,admissionSnapshot,liveOwners=[],localActivitySourceConnected=false}){
 const matcher=createNativeTargetMatcher(queueSnapshot),matches=value=>targets.some(target=>matcher(target,value)),issues=[],maximum=100;
 const jobs=(queueSnapshot.jobs||[]).filter(matches),requests=(admissionSnapshot.requests||[]).filter(matches),locals=liveOwners.filter(matches);
 const unresolved=(admissionSnapshot.requests||[]).filter(value=>(['running','pausing','unconfirmed','queued-capacity','queued-resource'].includes(value.status)||value.lease)&&targets.some(target=>(target.nativeRef||target.commandFingerprint!==undefined)&&matcher({projectId:target.projectId,ownerType:target.ownerType,ownerId:target.ownerId},value)&&!matcher.hasReference(target,value)));
 if(unresolved.length)issues.push({code:'CENTER_EXECUTION_SCOPE_UNCONFIRMED',count:unresolved.length});
 const pending=jobs.filter(job=>!['completed','cancelled','error'].includes(job.state)||job.resourceLease),pendingRequests=requests.filter(request=>!['completed','stopped','error','paused'].includes(request.status)||request.lease);
 const pickedJobs=[...pending,...jobs.filter(job=>!pending.includes(job))].slice(0,maximum),pickedRequests=[...pendingRequests,...requests.filter(request=>!pendingRequests.includes(request))].slice(0,maximum);
 if(jobs.length>maximum||requests.length>maximum||locals.length>maximum)issues.push({code:'CENTER_EXECUTION_DETAIL_LIMITED'});
 const pausedProjects=Array.isArray(queueSnapshot.pausedProjects)?queueSnapshot.pausedProjects:null,global=typeof queueSnapshot.globalPaused==='boolean'?queueSnapshot.globalPaused:null;
 if(global===null||pausedProjects===null)issues.push({code:'CENTER_PAUSE_SNAPSHOT_UNAVAILABLE'});
 if(!localActivitySourceConnected)issues.push({code:'CENTER_LOCAL_ACTIVITY_SOURCE_NOT_CONNECTED'});
 const unboundLocals=liveOwners.filter(value=>targets.some(target=>target.commandFingerprint!==undefined&&matcher({projectId:target.projectId,ownerType:target.ownerType,ownerId:target.ownerId},value)&&!matcher.hasReference(target,value)));if(unboundLocals.length)issues.push({code:'CENTER_LOCAL_ACTIVITY_SCOPE_UNCONFIRMED',count:unboundLocals.length});
 const active=requests.filter(value=>['running','pausing'].includes(value.status)&&value.nativeDispatch?.threadId&&value.nativeDispatch.turnId&&!value.nativeDispatch.terminalStatus),activeTurns=new Set(active.map(value=>JSON.stringify([value.projectId,value.nativeDispatch.threadId,value.nativeDispatch.turnId])));
 const view={queueRevision:queueSnapshot.revision??null,pauses:{global,project:pausedProjects?pausedProjects.includes(projectId):null,nativeProjects:[...new Set(targets.map(ref=>ref.projectId))].map(id=>({projectId:id,paused:pausedProjects?pausedProjects.includes(id):null})),local:pickedJobs.map(job=>({jobId:job.jobId,projectId:job.projectId,manualPaused:typeof job.manualPaused==='boolean'?job.manualPaused:null}))},
  activeConfirmed:activeTurns.size>0||locals.some(owner=>['running','pausing'].includes(owner.status))?true:issues.length?null:false,activeTurns:activeTurns.size,
  queueJobs:pickedJobs.map(job=>savedFields(job,['jobId','projectId','ownerType','ownerId','commandId','nativeRef','attempt','createdAt','state','manualPaused','stopRequested','reason','resourceLease'])),
  requests:pickedRequests.map(request=>({ ...savedFields(request,['requestId','projectId','ownerType','ownerId','status','reasonCode','acceptedAt','startedAt','finishedAt','requiresModel','accountGeneration']),
   nativeDispatch:request.nativeDispatch?savedFields(request.nativeDispatch,['threadId','turnId','terminalStatus']):null,
   lease:request.lease?{...savedFields(request.lease,['leaseId','generation','requestId','projectId','ownerType','ownerId','accountGeneration']),...(request.lease.resourceLease?{resourceLease:savedFields(request.lease.resourceLease,['leaseId','generation'])}:{})}:null,
   resourceParent:request.resourceParent?savedFields(request.resourceParent,['parentProjectId','parentOwnerType','parentOwnerId','parentLeaseId','parentGeneration']):null,
   resourceClaims:(request.resourceClaims||[]).map(claim=>savedFields(claim,['resourceRoot','domain','namespace','mode','confidence','recursive']))})),
  localOwners:locals.slice(0,maximum).map(owner=>savedFields(owner,['projectId','ownerType','ownerId','status'])),
  provider:savedFields(admissionSnapshot,['admissionOpen','providerBlocked','rateLimitedUntil','hardCeiling','effectiveCapacity','used','available']),
  projectFences:(admissionSnapshot.fencedProjects||[]).filter(id=>id===projectId||targets.some(ref=>ref.projectId===id)),
  coverage:{complete:!issues.length,issues,totalQueueJobs:jobs.length,totalRequests:requests.length,localActivitySourceConnected}};
 invariant(Buffer.byteLength(JSON.stringify(view))<=1024*1024,'CENTER_READ_LIMIT','Native execution detail exceeds its display budget.');return view;
}
module.exports={sectionExecutionTargets,nativeExecutionView};
