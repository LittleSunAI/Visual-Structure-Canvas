'use strict';
const {IdeaArchitectStore}=require('../idea-architect/store');
const {IaImmutableDocumentRevisionStore}=require('./project-runtime-factory');
const {invariant}=require('../multi-project/errors');
const {createNativeReadBudget}=require('../multi-project/bounded-file-read');
const {aggregateNativeTurnUsage}=require('../multi-project/control-center-usage');
const {savedRevision,savedPage}=require('../multi-project/control-center-read-utils');

// A compact pointer to saved diagnosis, never proof of physical termination.
function incidentBrief(run){
 const incident=run?.activeIncident;if(!incident||incident.status==='RESOLVED')return null;
 const value=String(incident.evidenceRef||''),points=Array.from(value),truncated=points.length>420;
 return {incidentId:incident.incidentId,kind:incident.kind,status:incident.status,evidenceRef:truncated?points.slice(0,420).join('')+'…':value,truncated,diagnosticSection:'errors'};
}

// Resolve one already-bound native Workflow project and immutable workspace.
// Does not call runtimeProvider, Idea service.owner, prepare, ensure or recovery.
class ProjectWorkflowReadonlyReader{
 constructor({store,layout,prompts=null,conversations=null,journal=null,receipts=null,usageForContext=null}){Object.assign(this,{store,layout,prompts,conversations,journal,receipts,usageForContext});}
 async documents(context,nativeProjectId,{signal}={}){
  const ids=this.layout.ownedProjectIdsReadonly(context.projectId,{ownerRoot:context.canvasStoreRoot});invariant(ids.includes(nativeProjectId),'TARGET_MISMATCH','Native Workflow project belongs to another catalog owner.');
  const project=await this.store.readProjectReadonly(nativeProjectId,{signal});invariant(project,'CENTER_DETAIL_UNAVAILABLE','Saved native project is unavailable.');
  const ideas=new IdeaArchitectStore({projectStore:context.canvasStoreRoot,projectId:context.projectId,deferLayoutRead:true}),workspace=await ideas.readWorkspaceMetadataReadonly(project.thinkerWorkspaceId,{signal});
  invariant(workspace,'CENTER_DETAIL_UNAVAILABLE','Native immutable workspace is unavailable.');
  return {project,store:new IaImmutableDocumentRevisionStore({documentRoot:workspace.documentRoot,workspaceId:project.thinkerWorkspaceId})};
 }
 async run(context,nativeProjectId,runId,options={}){
  const documents=await this.documents(context,nativeProjectId,options);
  const result=await this.store.readRunSnapshotReadonly(nativeProjectId,runId,{...options,documentRevisionExists:ref=>documents.store.revisionExistsReadonly(ref,options)});
  return {...result,documents};
 }

 // Lightweight saved facts for one overview card. Never enumerate a run's
 // journal or turns here: a summary is not a native completion receipt.
 async summary(context,nativeProjectId,taskId,{runId,signal}={}){
  const budget=createNativeReadBudget(768*1024);
  return budget.run(async()=>{
   const documents=await this.documents(context,nativeProjectId,{signal});
   const task=await this.store.readTaskReadonly(nativeProjectId,taskId,{signal,maxBytes:64*1024});
   invariant(task,'CENTER_DETAIL_UNAVAILABLE','Saved native task is unavailable.');
   const selected=runId===undefined?task.selectedRunId:runId;
   invariant(selected?typeof selected==='string'&&task.runIds.includes(selected):task.runIds.length===0&&!task.selectedRunId,'TARGET_MISMATCH','Overview run differs from the captured task.');
   const truncatedFields=[];
   const text=(value,key,max=420)=>{
    if(typeof value!=='string'||!value.trim())return null;
    const points=Array.from(value.trim());if(points.length>max)truncatedFields.push(key);
    return points.length>max?points.slice(0,max).join('')+'…':value.trim();
   };
   let run=null,input=null,inputHash=null;
   if(selected){
    run=await this.store.readRunStateReadonly(nativeProjectId,selected,{signal,maxBytes:128*1024});
    invariant(run?.taskId===taskId,'TARGET_MISMATCH','Overview run belongs to another task.');
    const saved=await documents.store.readImmutableRevisionReadonly(run.documentRefs.taskSnapshot,{signal,maxBytes:64*1024});
    const metadata=saved.artifact.metadata;
    invariant(saved.artifact.documentKind==='TASK_SNAPSHOT'&&metadata?.projectId===nativeProjectId&&metadata.taskId===taskId&&metadata.runId===run.runId,'TARGET_MISMATCH','Overview assignment differs from the captured run.');
    const parsed=JSON.parse(saved.artifact.serialized);input=parsed.currentTask||parsed.command?.currentTask||parsed.body||parsed;inputHash=saved.artifact.bodyHash;
   }
   const active=run?run.activeWorkItemIds.map(id=>run.workItems[id]):[];
   const queued=run&&!active.length&&run.status==='RUNNING'?Object.values(run.workItems).filter(work=>work.state==='QUEUED'):[];
   const work=active.length?active:queued;
   const issue=run?Object.values(run.issues).find(value=>value.status==='OPEN'&&(value.candidateRevision===undefined||value.candidateRevision===run.candidateRef?.revision)):null;
   await this.#unchanged(context,nativeProjectId,documents.project,task,signal);
   if(run){const latest=await this.store.readRunStateReadonly(nativeProjectId,run.runId,{signal,maxBytes:128*1024});invariant(JSON.stringify(latest)===JSON.stringify(run),'CENTER_READ_CHANGED','Overview run changed during read.');}
   return {assignment:text(input?.instruction??(!run?task.intent:null),'assignment'),expectedResult:text(input?.expectedResult,'expectedResult',220),
    currentWork:work.slice(0,2).map((item,index)=>({title:text(run.route==='DIRECT'&&item.kind==='EXECUTE'&&item.targetRef===run.documentRefs.directOrder?input.instruction:item.objective,'work'+index,240),role:item.role,state:item.state})),additionalWork:Math.max(0,work.length-2),
    issue:text(issue?.problem,'issue',220),incident:incidentBrief(run),stage:run?.stage??null,status:run?.status??null,
    sourceRevision:{nativeProjectId,taskId,taskGeneration:task.currentTaskGeneration,taskRecordRevision:savedRevision(task),transferRevision:run?.transferRevision??task.transferRevision,runId:run?.runId??null,runRevision:run?.stateRevision??null,inputHash},
    truncatedFields,coverage:{complete:true,source:run?'immutable-task-and-saved-run':'saved-task-intent',journalVerified:false},readIo:budget.snapshot()};
  });
 }

 // A selected task/run pair, never a fallback to the newest unrelated run.
 // Revalidate the task, project settings and owner binding after awaited I/O.
 async task(context,nativeProjectId,taskId,{runId,signal,maxBytes=8*1024*1024,maxJournalBytes=4*1024*1024,eventTail=32,eventPage=null,turnLimit=0,turnPage=null}={}){
  const budget=createNativeReadBudget(maxBytes);
  return budget.run(async()=>{
   signal?.throwIfAborted();
   const documents=await this.documents(context,nativeProjectId,{signal}),task=await this.store.readTaskReadonly(nativeProjectId,taskId,{signal});
   invariant(task,'CENTER_DETAIL_UNAVAILABLE','Saved native task is unavailable.');
   invariant(runId===undefined||runId===null&&task.runIds.length===0&&!task.selectedRunId||typeof runId==='string'&&runId.length>0,'TARGET_MISMATCH','Explicit native run identity is invalid.');
   const selectedRunId=runId===undefined?task.selectedRunId:runId;
   invariant(selectedRunId||task.runIds.length===0,'CENTER_DETAIL_UNAVAILABLE','Native selected run is unavailable.');
   invariant(!selectedRunId||task.runIds.includes(selectedRunId),'TARGET_MISMATCH','Native run does not belong to the selected task.');
   let snapshot=null;
   if(selectedRunId){
    snapshot=await this.store.readRunSnapshotReadonly(nativeProjectId,selectedRunId,{signal,maxJournalBytes,eventTail,eventPage,turnLimit,turnPage,documentRevisionExists:ref=>documents.store.revisionExistsReadonly(ref,{signal})});
    invariant(snapshot.state?.taskId===task.taskId,'TARGET_MISMATCH','Saved native run belongs to another task or is absent.');
   }
   await this.#unchanged(context,nativeProjectId,documents.project,task,signal);
   if(snapshot?.state)await this.store.assertRunSnapshotCurrentReadonly(snapshot.state,{signal});
   return {project:documents.project,task,run:snapshot?.state??null,events:snapshot?.events??[],...(snapshot?.eventPage?{eventPage:snapshot.eventPage}:{}),...(snapshot?.turns?{turns:snapshot.turns}:{}),coverage:{complete:true,runSelected:Boolean(selectedRunId),...(snapshot?.coverage||{})},sourceRevision:{taskRecordRevision:savedRevision(task),taskGeneration:task.currentTaskGeneration,transferRevision:task.transferRevision,lifecycleRevision:task.lifecycleRevision??0,projectSettingsRevision:documents.project.projectSettingsRevision,runRevision:snapshot?.sourceRevision??null},readIo:budget.snapshot()};
  });
 }

 async #unchanged(context,nativeProjectId,project,task,signal){
  signal?.throwIfAborted();
  invariant(this.layout.ownedProjectIdsReadonly(context.projectId,{ownerRoot:context.canvasStoreRoot}).includes(nativeProjectId),'TARGET_MISMATCH','Native Workflow owner changed during read.');
  const latestTask=await this.store.readTaskReadonly(nativeProjectId,task.taskId,{signal}),latestProject=await this.store.readProjectReadonly(nativeProjectId,{signal});
  invariant(JSON.stringify(task)===JSON.stringify(latestTask)&&JSON.stringify(project)===JSON.stringify(latestProject),'CENTER_READ_CHANGED','Native task or project changed during read.');
 }

 // Open only an immutable reference already named by this exact run. The
 // artifact/receipt/hash validators remain the native document owner's job.
 async document(context,nativeProjectId,taskId,{runId,reference,signal,maxBytes=12*1024*1024}={}){
  const budget=createNativeReadBudget(maxBytes);
  return budget.run(async()=>{
   const snapshot=await this.task(context,nativeProjectId,taskId,{runId,signal}),run=snapshot.run;
   invariant(run,'CENTER_DETAIL_UNAVAILABLE','An immutable document requires a saved run.');
   const refs=Object.values(run.documentRefs).filter(value=>typeof value==='string');
   invariant(typeof reference==='string'&&refs.includes(reference),'TARGET_MISMATCH','Document is not bound to the selected run.');
   const documents=await this.documents(context,nativeProjectId,{signal}),result=await documents.store.readImmutableRevisionReadonly(reference,{signal});
   const metadata=result.artifact.metadata;
   if(metadata)for(const [key,value]of Object.entries({projectId:nativeProjectId,taskId,runId:run.runId}))invariant(metadata[key]===undefined||metadata[key]===value,'TARGET_MISMATCH','Document provenance belongs to another native subject.');
   await this.#unchanged(context,nativeProjectId,snapshot.project,snapshot.task,signal);
   await this.store.assertRunSnapshotCurrentReadonly(run,{signal});
   return {reference,...result,sourceRevision:snapshot.sourceRevision,coverage:{complete:true},readIo:budget.snapshot()};
  });
 }

 async section(context,nativeProjectId,taskId,{section,runId,signal,channel='advisor',cursor=null,limit=30,reference,documentRef,versionId,workItemId,threadId,turnId,attempt,newestFirst=false,latestThread=false}={}){
  invariant(typeof newestFirst==='boolean'&&typeof latestThread==='boolean','CENTER_READ_LIMIT','Invalid native turn order.');
  const supported=['overview','work','chats','changes','checks','materials','errors','events','result','statistics','settings'];
  invariant(supported.includes(section),'CENTER_SECTION_UNAVAILABLE','This native Workflow section is not available yet.');
  if(section==='events'||section==='checks'||section==='chats'&&channel==='execution'){
   invariant(Number.isSafeInteger(limit)&&limit>0&&limit<=100,'CENTER_READ_LIMIT','Invalid native event page size.');
   invariant(cursor===null||cursor&&typeof cursor==='object'&&Number.isSafeInteger(cursor.offset)&&cursor.offset>=0,'CENTER_READ_CHANGED','Invalid native event cursor.');
  }
  const budget=createNativeReadBudget(12*1024*1024);
  return budget.run(async()=>{
   const snapshot=await this.task(context,nativeProjectId,taskId,{runId,signal,eventTail:0,eventPage:section==='events'?{offset:cursor?.offset??0,limit}:null,turnLimit:section==='statistics'?100:section==='chats'&&channel==='execution'&&this.receipts?limit:0,turnPage:section==='chats'&&channel==='execution'&&this.receipts?{offset:cursor?.offset??0,selectors:{workItemId,threadId,turnId,attempt},newestFirst,latestThread}:null}),{project,task,run}=snapshot,issues=[];
   const select=(value,keys)=>Object.fromEntries(keys.filter(key=>value?.[key]!==undefined).map(key=>[key,value[key]]));
   let data;
   if(reference!==undefined&&section==='changes'){
    invariant(this.journal&&typeof documentRef==='string'&&(versionId===undefined||typeof versionId==='string'),'TARGET_MISMATCH','Native file opening needs an exact journal entry/path/version.');
    invariant(versionId!==undefined||nativeProjectId===context.projectId,'CENTER_DETAIL_UNAVAILABLE','Current variant file root is not proven by the catalog owner. Open its saved version instead.');
    const file=await this.journal.readFileReadonly({projectId:nativeProjectId,ownerType:'project-workflow',ownerId:taskId,entryId:reference,relativePath:documentRef,versionId:versionId??null,projectRoot:context.workingRoot||context.sourceRoot,cursor,signal});data={file};if(!file.coverage.complete)issues.push({code:file.coverage.code});
   }else if(reference!==undefined){
    invariant(section==='materials'&&typeof reference==='string','TARGET_MISMATCH','Exact document opening belongs to the materials section.');
    const document=await this.document(context,nativeProjectId,taskId,{runId:run?.runId,reference,signal});data={document};
   }else if(section==='overview'){
    let input=null;
    if(run){const documents=await this.documents(context,nativeProjectId,{signal}),saved=await documents.store.readImmutableRevisionReadonly(run.documentRefs.taskSnapshot,{signal});
     const metadata=saved.artifact.metadata;invariant(saved.artifact.documentKind==='TASK_SNAPSHOT'&&metadata?.projectId===nativeProjectId&&metadata.taskId===taskId&&metadata.runId===run.runId,'TARGET_MISMATCH','Task snapshot provenance differs from the selected run.');
     input={reference:run.documentRefs.taskSnapshot,bodyHash:saved.artifact.bodyHash,serialized:saved.artifact.serialized};}
    data={task:select(task,['title','intent','recordStatus','createdAt','updatedAt','accessMode','currentTaskGeneration','transferRevision','selectedRunId','runIds']),input,run:run?select(run,['runId','route','stage','status','createdAt','updatedAt','activeWorkItemIds','pendingQuestion','activeIncident','pauseRequested','interruptRequested','executionParent','admissionClosed']):null,configuredSettings:run?.settingsSnapshot??null};
   }else if(section==='chats'){
    invariant(['advisor','thinker','execution'].includes(channel),'TARGET_MISMATCH','Unknown native task channel.');
    let page;
    if(channel==='execution'&&this.receipts&&run){
     const selectors={workItemId,threadId:snapshot.turns.selectedThreadId??threadId,turnId,attempt},scope=JSON.stringify([nativeProjectId,taskId,run.runId,'execution',selectors,newestFirst]),revision=savedRevision(snapshot.sourceRevision),page=snapshot.turns.page;
     invariant(Object.values(selectors).every(value=>value===undefined)||page.total>0||workItemId&&run.workItems[workItemId]&&threadId===undefined&&turnId===undefined&&attempt===undefined,'TARGET_MISMATCH','Native execution turn is not bound to this selected task/run.');
     invariant(cursor===null||cursor.revision===revision&&cursor.scope===scope&&cursor.offset<page.total,'CENTER_READ_CHANGED','Native turn source or scope changed.');
     const nativePage={items:snapshot.turns.items,total:page.total,cursor:page.nextOffset===null?null:{revision,scope,offset:page.nextOffset}},items=[];
     if(!snapshot.turns.coverage.complete||snapshot.turns.coverage.unboundDispatchCount)issues.push({code:'CENTER_EXECUTION_TURN_HISTORY_PARTIAL'});
     for(const item of nativePage.items){
      const value={...item,role:run.workItems[item.workItemId]?.role??null};
      if(!item.receiptRef){value.responseUnavailable=true;issues.push({code:'CENTER_EXECUTION_RECEIPT_NOT_BOUND',dispatchEventId:item.dispatchEventId});}
      else try{const {payload}=await this.receipts.readReadonly(item.receiptRef,{projectId:nativeProjectId,runId:run.runId,workItemId:item.workItemId,signal,maxBytes:1024*1024});
       value.response=select(payload,['rawResponse','structuredOutput','activities','codeStats','recordedAt','instructionDelivery','contextDelivery']);value.receiptReportedProfile=select(payload,['modelId','reasoningEffort']);value.providerModelConfirmed=false;value.rawResponseAvailable=payload.rawResponse!==undefined&&payload.rawResponse!==null;
       if(!value.rawResponseAvailable)issues.push({code:'CENTER_EXECUTION_RAW_TEXT_NOT_RECORDED',dispatchEventId:item.dispatchEventId});
      }catch(error){if(signal?.aborted||error.code==='CENTER_READ_LIMIT')throw error;value.responseUnavailable=true;issues.push({code:'CENTER_EXECUTION_RECEIPT_UNAVAILABLE',dispatchEventId:item.dispatchEventId});}
      items.push(value);
     }
     data={channel,scope:'run',runId:run.runId,items,conversations:snapshot.turns.conversations,selectedThreadId:snapshot.turns.selectedThreadId,cursor:nativePage.cursor,total:nativePage.total,...(workItemId&&run.workItems[workItemId]?{assignment:select(run.workItems[workItemId],['workItemId','kind','role','state','targetRef','objective','expectedOutcome'])}:{}),turnCoverage:snapshot.turns.coverage,textSource:'native-turn-receipts',fullTaskTranscriptAvailable:false};
     issues.push({code:'CENTER_EXECUTION_REQUEST_TRANSCRIPT_NOT_RECORDED'});
    }else if(channel==='execution'){invariant(this.journal,'CENTER_SECTION_UNAVAILABLE','Native task work journal is unavailable.');page=await this.journal.pageReadonly({projectId:nativeProjectId,ownerType:'project-workflow',ownerId:taskId,filter:'message',cursor,limit,signal});}
    else{invariant(this.conversations,'CENTER_SECTION_UNAVAILABLE','Native saved task conversation is unavailable.');page=await this.conversations.pageReadonly(nativeProjectId,taskId,{channel,cursor,limit,signal});}
    if(page){data={channel,scope:'task',channels:['advisor','thinker','execution'],items:page.items,cursor:page.cursor,sourceRevision:page.sourceRevision??null,sourceCoverage:page.coverage,...(channel==='execution'?{textSource:'retained-native-journal',fullTurnTextAvailable:false}:{})};
     if(!page.coverage.complete)issues.push({code:page.coverage.code||'CENTER_CHANNEL_PARTIAL'});}
   }else if(section==='changes'){
    invariant(this.journal,'CENTER_SECTION_UNAVAILABLE','Native changes journal is unavailable.');
    const page=await this.journal.pageReadonly({projectId:nativeProjectId,ownerType:'project-workflow',ownerId:taskId,filter:'file',cursor,limit,signal});
    data={scope:'task',items:page.items,cursor:page.cursor,sourceRevision:page.sourceRevision??null,sourceCoverage:page.coverage,source:'retained-native-journal',completeMutationInventory:false};
    if(!page.coverage.complete)issues.push({code:page.coverage.code||'CENTER_CHANGES_PARTIAL'});
   }else if(section==='work')data={run:run?select(run,['runId','status','stage','createdAt','updatedAt']):null,planApplicability:{required:typeof run?.settingsSnapshot?.usePlan==='boolean'?run.settingsSnapshot.usePlan:null,source:'selected-run-issued-settings'},documentRefs:run?.documentRefs??{},planContractSnapshot:run?.planContractSnapshot??null,specificationSet:run?.specificationSet??null,items:savedPage(Object.values(run?.workItems||{}),{section,channel,cursor,limit},savedRevision([context.projectId,nativeProjectId,taskId,run?.runId??null,snapshot.sourceRevision])),activeWorkItemIds:run?.activeWorkItemIds??[],executionParent:run?.executionParent??null};
   else if(section==='checks'){
    const ref=run?.documentRefs.verificationPlan??null,required=run?.settingsSnapshot?.verificationPlanEnabled??null;
    let verificationPlan={reference:ref,bodyHash:null,total:null,page:null,coverage:{complete:required===false&&!ref,source:'selected-native-verification-plan',status:required===false&&!ref?'not-applicable':'not-recorded'},currentSourceVerified:false};
    if(ref){
     try{const documents=await this.documents(context,nativeProjectId,{signal}),saved=await documents.store.readImmutableRevisionReadonly(ref,{signal,maxBytes:4*1024*1024}),metadata=saved.artifact.metadata;
      invariant(saved.artifact.documentKind==='VERIFICATION_PLAN','TARGET_MISMATCH','Selected verification plan has another document kind.');
      if(metadata)for(const [key,value]of Object.entries({projectId:nativeProjectId,taskId,runId:run.runId}))invariant(metadata[key]===undefined||metadata[key]===value,'TARGET_MISMATCH','Verification plan belongs to another native subject.');
      let parsed;try{parsed=JSON.parse(saved.artifact.serialized);}catch{throw Object.assign(Error('Saved verification plan is not valid JSON.'),{code:'CENTER_VERIFICATION_PLAN_INVALID'});}
      invariant(parsed&&Array.isArray(parsed.checks)&&parsed.checks.length<=10000&&parsed.checks.every(check=>check&&typeof check==='object'&&!Array.isArray(check)),'CENTER_VERIFICATION_PLAN_INVALID','Saved verification plan has no bounded check list.');
      const revision=savedRevision([context.projectId,nativeProjectId,taskId,run.runId,ref,saved.artifact.bodyHash,snapshot.sourceRevision]);
      verificationPlan={reference:ref,bodyHash:saved.artifact.bodyHash,total:parsed.checks.length,page:savedPage(parsed.checks,{section:'checks',list:'verification-plan',cursor,limit},revision),coverage:{complete:true,source:'selected-native-verification-plan',status:'bound-immutable'},currentSourceVerified:false};
     }catch(error){if(signal?.aborted||['TARGET_MISMATCH','CENTER_READ_CHANGED','CENTER_READ_LIMIT','READ_LIMIT','READ_SOURCE_CHANGED'].includes(error.code))throw error;verificationPlan.coverage={complete:false,source:'selected-native-verification-plan',status:'unavailable',code:error.code||'READ_FAILED'};issues.push({code:'CENTER_VERIFICATION_PLAN_UNAVAILABLE',reason:error.code||'READ_FAILED'});}
    }else if(required!==false)issues.push({code:'CENTER_VERIFICATION_PLAN_NOT_RECORDED'});
    data={subject:run?select(run,['runId','generation','candidateRef','baselineRef','executionBasis']):null,finalChecks:run?.finalChecks??null,userAcceptance:run?.userAcceptance??null,issues:Object.values(run?.issues||{}),policy:run?.settingsSnapshot??null,verificationPlanRef:ref,verificationPlan,currentSourceVerified:false};
   }
   else if(section==='materials')data={documentRefs:run?.documentRefs??{},acceptedInputSet:run?.acceptedInputSet??null,executionBasis:run?.executionBasis??null};
   else if(section==='errors')data={incident:run?.activeIncident??null,issues:Object.values(run?.issues||{}),pendingQuestion:run?.pendingQuestion??null};
   else if(section==='events'){
    const revision=savedRevision(snapshot.sourceRevision),scope=JSON.stringify([nativeProjectId,taskId,run?.runId??null,section,channel]),page=snapshot.eventPage??{offset:0,total:0,nextOffset:null};
    invariant(cursor===null||cursor.revision===revision&&cursor.scope===scope&&cursor.offset<page.total,'CENTER_READ_CHANGED','Native event source or scope changed.');
    data={items:snapshot.events,total:page.total,cursor:page.nextOffset===null?null:{revision,scope,offset:page.nextOffset},hasMore:page.nextOffset!==null,journalEventCount:page.total,source:'validated-native-run-journal'};
   }
   else if(section==='result')data={status:run?.status??null,result:run?.result??null,candidateRef:run?.candidateRef??null,documentRefs:run?.documentRefs??{},finalChecks:run?.finalChecks??null,userAcceptance:run?.userAcceptance??null};
   else if(section==='statistics'){
    invariant(this.receipts&&this.usageForContext,'CENTER_SECTION_UNAVAILABLE','Native receipt and usage owners are unavailable.');
    const observations=[],expectedTurns=[],samples=[],turns=snapshot.turns;
    if(!turns?.coverage.complete||turns.coverage.unboundDispatchCount)issues.push({code:'CENTER_TURN_COVERAGE_INCOMPLETE'});
    for(const item of turns?.items||[]){
     signal?.throwIfAborted();if(!item.receiptRef)continue;
     expectedTurns.push({projectId:nativeProjectId,threadId:item.threadId,turnId:item.turnId});
     try{const {payload}=await this.receipts.readReadonly(item.receiptRef,{projectId:nativeProjectId,runId:run.runId,workItemId:item.workItemId,signal,maxBytes:1024*1024});
      observations.push({...item,receiptReportedProfile:{modelId:payload.modelId,reasoningEffort:payload.reasoningEffort},providerModelConfirmed:false,instructionDelivery:payload.instructionDelivery??null,invocationReceipt:payload.invocationReceipt??null,codeStats:payload.codeStats??null,recordedAt:payload.recordedAt??null});
      // Historical flat receipts may have normalized a thread cumulative total.
      // Only an explicit last counter is suitable for a per-turn aggregate.
      if(payload.usage?.counterBasis==='explicit-last'||payload.usage?.last&&payload.usage.counterBasis===undefined)samples.push({projectId:nativeProjectId,threadId:item.threadId,turnId:item.turnId,usage:payload.usage,recordedAt:payload.recordedAt,source:'native-turn-receipt-last'});
     }catch(error){if(signal?.aborted)throw error;issues.push({code:'CENTER_TURN_RECEIPT_UNAVAILABLE',dispatchEventId:item.dispatchEventId});}
    }
    const threadIds=[...new Set(expectedTurns.map(item=>item.threadId))];
    if(threadIds.length){try{const usage=await this.usageForContext(context).readReadonly(context.sourceRoot,{threadIds,signal});
      for(const sample of usage.records)if(sample.usage?.last&&sample.usage.counterBasis==='explicit-last')samples.push({...sample,projectId:nativeProjectId,source:'native-usage-statistics-last'});
     }catch(error){if(signal?.aborted)throw error;issues.push({code:'CENTER_USAGE_SOURCE_UNAVAILABLE'});}}
    const usage=aggregateNativeTurnUsage({expectedTurns,samples,sourceComplete:!issues.length});
    if(!usage.coverage.complete)issues.push({code:'CENTER_USAGE_PARTIAL'});
    data={usage,turns:observations,turnCoverage:turns?.coverage??null,modelEvidence:'native-receipt-reported; provider confirmation is separate',spendTotal:null,accountLimitShare:null};
   }
   else if(section==='settings'){
    const future=select(project,['projectSettingsRevision','projectAutonomyMode','projectAutonomyModeRevision','workflowProfile','planningMode','planDetail','executionMode','checkAfterEachStep','localStepCheck','specConsistencyEnabled','specRoleInstructions','finalVerificationEnabled','enabledFinalChecks','finalCheckScope','finalCheckBehavior','verificationPlanMode','verificationPlanExecutionMode','maxCheckSweeps','screenshotMode','screenshotInstructions','verificationParticipation','preparationInstructions','executionInstructions','verificationInstructions','helperAgents','accessMode','applyProjectRules','savedCustomPolicy','usePlan','projectPlanDetailProfile','stepCheckEnabled','verificationPlanEnabled','projectRoleProfiles','projectCheckPolicy','projectMapSettings']);
    let promptSnapshot=null;const revision=run?.settingsSnapshot.promptSelectionRevision;
    if(revision&&this.prompts){const prompts=await this.prompts.readReadonly(nativeProjectId,revision,{signal});promptSnapshot=prompts.snapshot;if(!prompts.coverage.complete)issues.push({code:prompts.coverage.code});}
    else if(run)issues.push({code:'PROJECT_PROMPT_NOT_RECORDED'});
    data={historical:run?{runId:run.runId,settings:run.settingsSnapshot,promptSnapshot}:null,future};
   }
   await this.#unchanged(context,nativeProjectId,project,task,signal);if(run)await this.store.assertRunSnapshotCurrentReadonly(run,{signal});
   return {projectId:context.projectId,nativeProjectId,ownerType:'project-workflow',nativeKind:'workflow-task',ownerId:taskId,taskId,runId:run?.runId??null,...(reference!==undefined?{reference}:{}),...(section==='changes'&&reference!==undefined?select({documentRef,versionId},['documentRef','versionId']):{}),...(section==='chats'&&channel==='execution'&&this.receipts&&run?select({workItemId,threadId,turnId,attempt},['workItemId','threadId','turnId','attempt']):{}),section,data,sourceRevision:section==='changes'&&reference!==undefined?{owner:snapshot.sourceRevision,file:data.file.sourceRevision}:snapshot.sourceRevision,coverage:{complete:issues.length===0,issues,source:'native-workflow',runSelected:Boolean(run)},readIo:budget.snapshot()};
  });
 }
}
module.exports={ProjectWorkflowReadonlyReader,incidentBrief};
