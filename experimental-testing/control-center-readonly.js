'use strict';
const {invariant}=require('../multi-project/errors');
const {savedRevision,savedFields,savedPage}=require('../multi-project/control-center-read-utils');
const {aggregateNativeTurnUsage}=require('../multi-project/control-center-usage');
const nativeResponseFile=/^TURN-(advisor|collector|analyst|executor)-[A-Za-z0-9_-]{1,150}\.json$/u;

async function readTestingInvocationReadonly({store,context,target}){
 const taskId=target.taskId??target.ownerId;
 invariant(target.nativeKind==='testing-task'&&target.ownerId===taskId&&typeof target.operationId==='string'&&target.operationId,'TARGET_MISMATCH','Select an exact native testing invocation.');
 const receipt=await new (require('./cycle-receipt-store').ExperimentalCycleReceiptStore)({store}).readReadonly(context.projectId,target.operationId,{signal:target.signal});
 invariant(receipt&&receipt.operationId===target.operationId&&receipt.continuation?.taskId===taskId&&receipt.nativeOwnerId===taskId&&receipt.ownerId===(receipt.kind==='advisor'?'advisor:'+taskId:taskId)&&receipt.kind===receipt.continuation.kind&&['advisor','probe','analysis','changes','promotion-prepare','promotion-confirm','promotion-revert','file-recovery','restore'].includes(receipt.kind),'TARGET_MISMATCH','Native testing invocation belongs to another task or kind.');
 const {physicalPath}=require('../multi-project/model-source-permissions');
 invariant(typeof receipt.sourceRoot==='string'&&receipt.sourceRoot&&typeof receipt.testingRoot==='string'&&receipt.testingRoot&&physicalPath(receipt.sourceRoot)===physicalPath(context.sourceRoot)&&physicalPath(receipt.testingRoot)===physicalPath(store.paths(context.projectId).root),'TARGET_MISMATCH','Native testing invocation roots changed.');
 for(const key of ['runId','analysisId','changeId'])if(target[key]!==undefined)invariant(target[key]===receipt.continuation[key],'TARGET_MISMATCH','Selected native testing result differs from its invocation.');
 return receipt;
}

const promotionProjection=(row,promotionKind,applications,runIds)=>{
 const matched=promotionKind==='candidate'&&row.applicationId?applications.filter(app=>app.applicationId===row.applicationId&&app.candidateId===row.candidateId&&app.taskId===row.taskId):[],linked=matched.length===1&&['APPLIED','REVERTED'].includes(matched[0].status);
 return {...row,promotionKind,sourceRunRecorded:runIds.has(row.runId),...(promotionKind==='candidate'?{applicationReceiptLinked:linked,linkedApplicationStatus:linked?matched[0].status:null,linkedApplicationRevertedAt:linked?matched[0].revertedAt??null:null}:{})};
};
async function readTestingSection({store,context,target,datasets=null}){
 const {section,signal}=target,taskId=target.taskId??target.ownerId;
 invariant(target.nativeKind==='testing-task'&&target.ownerId===taskId,'TARGET_MISMATCH','Exact testing task is required.');
 for(const key of ['threadId','turnId'])if(target[key]!==undefined)invariant(typeof target[key]==='string'&&target[key]&&target[key].length<=250&&!/[\r\n\0]/u.test(target[key]),'TARGET_MISMATCH','Exact native testing turn identity is invalid.');
 const state=await store.readReadonly(context.projectId,{signal}),task=state?.tasks.find(item=>(item.taskId??item.id)===taskId);
 invariant(task,'CENTER_DETAIL_UNAVAILABLE','Native testing task is unavailable.');
 const invocation=target.operationId!==undefined?await readTestingInvocationReadonly({store,context,target}):null;
 const primaryField={probe:'runId',analysis:'analysisId',changes:'changeId'}[invocation?.kind];
 if(primaryField&&typeof invocation.continuation[primaryField]==='string'&&[target.runId,target.analysisId,target.changeId].every(value=>value===undefined))target={...target,[primaryField]:invocation.continuation[primaryField]};
 const sources=[],issues=[];
 const readList=async(name,field)=>{const value=await store.readTaskJsonReadonly(context.projectId,taskId,name,{signal});sources.push({name,value});if(value===null){issues.push({code:'TESTING_SAVED_LIST_NOT_RECORDED',source:name});return [];}invariant(value.schemaVersion===1&&Array.isArray(value[field]),'CENTER_PROVIDER_INVALID','Native testing index is invalid.');return value[field];};
 let data,pageValues=null,pageKey=null,selected=null,responseIdentity=null,datasetRevision=null,journalCaptures=null,automaticRows=null;
 if(target.runId!==undefined||target.analysisId!==undefined||target.changeId!==undefined){
  invariant([target.runId,target.analysisId,target.changeId].filter(value=>value!==undefined).length===1,'TARGET_MISMATCH','Choose one exact native testing operation.');
  const [field,prefix,index,list]=target.runId!==undefined?['runId','RUN','RUN_INDEX.json','runs']:target.analysisId!==undefined?['analysisId','ANALYSIS','ANALYSIS_INDEX.json','analyses']:['changeId','CHANGE','CHANGE_INDEX.json','changes'];
  const rows=await readList(index,list);invariant(rows.some(item=>item[field]===target[field]),'TARGET_MISMATCH','Testing operation is not in this task index.');
  selected=await store.readTaskJsonReadonly(context.projectId,taskId,`${prefix}-${target[field]}.json`,{signal});invariant(selected&&selected[field]===target[field],'CENTER_DETAIL_UNAVAILABLE','Exact native testing operation is unavailable.');sources.push({name:`${prefix}-${target[field]}.json`,value:selected});
 }
 const readAutomatic=async runs=>{
  const record=await store.readTaskJsonReadonly(context.projectId,taskId,'AUTO_ANALYSIS.json',{signal});sources.push({name:'AUTO_ANALYSIS.json',value:record});
  if(record===null){issues.push({code:'TESTING_AUTOMATIC_ANALYSIS_QUEUE_NOT_RECORDED'});return null;}
  invariant(Array.isArray(record.requests)&&record.requests.every(row=>row&&typeof row==='object'&&!Array.isArray(row)),'CENTER_PROVIDER_INVALID','Native automatic analysis queue is invalid.');const seen=new Set(),analyses=record.requests.some(row=>row.analysisId)?await readList('ANALYSIS_INDEX.json','analyses'):[];
  const requests=[];for(const row of record.requests){
   invariant(row&&typeof row.runId==='string'&&runs.filter(run=>run.runId===row.runId).length===1&&!seen.has(row.runId)&&['PENDING','DISPATCHING','STARTED','COMPLETED','CANCELLED','NEEDS_ATTENTION','FAILED'].includes(row.status),'TARGET_MISMATCH','Automatic analysis request has a foreign or ambiguous native run/status.');seen.add(row.runId);
   let analysisRecorded=null,analysisHistoryLinked=null,analysisStatus=null;if(row.analysisId){
    invariant(typeof row.analysisId==='string'&&/^[A-Za-z0-9_-]{1,150}$/.test(row.analysisId),'TARGET_MISMATCH','Automatic analysis identity is invalid.');const name='ANALYSIS-'+row.analysisId+'.json',analysis=await store.readTaskJsonReadonly(context.projectId,taskId,name,{signal});sources.push({name,value:analysis});
    const matches=analyses.filter(item=>item.analysisId===row.analysisId);invariant(matches.length<=1,'TARGET_MISMATCH','Automatic analysis history is ambiguous.');for(const linked of [analysis,...matches].filter(Boolean))invariant(linked.analysisId===row.analysisId&&(linked.taskId===undefined||linked.taskId===taskId)&&linked.runIds?.includes(row.runId),'TARGET_MISMATCH','Automatic analysis receipt differs from its native run/task assignment.');
    analysisRecorded=analysis!==null;analysisHistoryLinked=analysisRecorded&&matches.length===1;analysisStatus=analysis?.status??null;if(!analysisRecorded)issues.push({code:'TESTING_AUTOMATIC_ANALYSIS_RECORD_NOT_AVAILABLE',analysisId:row.analysisId});else if(!analysisHistoryLinked)issues.push({code:'TESTING_AUTOMATIC_ANALYSIS_NOT_YET_INDEXED',analysisId:row.analysisId});
   }requests.push({...row,analysisRecorded,analysisHistoryLinked,analysisStatus});
  }
  return {...record,requests};
 };
 const documentRefs=['NOTEBOOK.md','PROBE_QUEUE.md','EXECUTION_PLAN.json'];
 if(target.reference!==undefined){
  const turnFile=typeof target.reference==='string'&&nativeResponseFile.exec(target.reference);
  const fileRef=typeof target.reference==='string'&&/^variant-file:(run|change|candidate|application):([A-Za-z0-9_-]{1,150}):(before|after)$/u.exec(target.reference);
  const datasetRef=typeof target.reference==='string'&&/^dataset:([A-Za-z0-9_-]{1,150})(?::([0-9]{1,6}))?$/u.exec(target.reference);
  invariant(section==='materials'&&(documentRefs.includes(target.reference)||datasetRef||fileRef)||section==='chats'&&turnFile,'TARGET_MISMATCH','Testing viewer needs an assigned task document or linked native response.');
  if(fileRef){
   const [,kind,nativeId,side]=fileRef,promotion=['candidate','application'].includes(kind),field=kind==='run'?'runId':'changeId';invariant(promotion?selected?.runId&&target.runId===selected.runId:selected?.[field]===nativeId,'TARGET_MISMATCH','Select the exact saved polygon operation or promotion source run for this version.');
   const file=await store.variantFileReadonly(context.projectId,taskId,{kind,nativeId,side,relativePath:target.documentRef,expectedHash:target.expectedDocumentHash,sourceRoot:context.sourceRoot,...(promotion?{runId:selected.runId}:{})},{signal});data={variantFile:file};datasetRevision=file.sourceRevision;responseIdentity={documentRef:file.relativePath};
  }else if(datasetRef){
   invariant(datasets&&selected?.analysisId,'CENTER_SECTION_UNAVAILABLE','Dataset export needs its exact selected native analysis.');
   invariant(datasetRef[2]===undefined||String(Number(datasetRef[2]))===datasetRef[2],'TARGET_MISMATCH','Native dataset export page reference must be canonical.');
   const exported=await datasets.readExportReadonly(context.projectId,taskId,{analysisId:selected.analysisId,runId:datasetRef[1],pageIndex:datasetRef[2]===undefined?null:Number(datasetRef[2]),signal});
   datasetRevision=exported.sourceRevision;data={dataset:exported,...(exported.rows?{rows:savedPage(exported.rows,target,exported.sourceRevision)}:{})};if(exported.rows)delete data.dataset.rows;issues.push({code:'TESTING_DATASET_IS_SAVED_ANALYSIS_EXPORT'});
  }else if(turnFile){
   invariant(target.channel===undefined||target.channel===turnFile[1],'TARGET_MISMATCH','Native testing response belongs to another role channel.');
   let link=selected;
   if(link)invariant(link.responseFile===target.reference,'TARGET_MISMATCH','Selected testing operation has a different native response.');
   else for(const [name,field] of [['CHAT.json','messages'],['RUN_INDEX.json','runs'],['ANALYSIS_INDEX.json','analyses'],['CHANGE_INDEX.json','changes']]){link=(await readList(name,field)).find(row=>row.responseFile===target.reference);if(link)break;}
   invariant(link,'TARGET_MISMATCH','Native testing response is not linked to this task history.');
   const value=await store.readTaskJsonReadonly(context.projectId,taskId,target.reference,{signal});
   invariant(value&&value.role===turnFile[1]&&(value.rawText===null||typeof value.rawText==='string')&&(!link.threadId||value.threadId===link.threadId)&&(!link.turnId||value.turnId===link.turnId),'CENTER_PROVIDER_INVALID','Native testing response has another role/thread/turn or invalid text.');sources.push({name:target.reference,value});
   invariant((target.threadId===undefined||target.threadId===value.threadId)&&(target.turnId===undefined||target.turnId===value.turnId),'TARGET_MISMATCH','Native testing response differs from the requested thread/turn.');responseIdentity=savedFields(value,['threadId','turnId']);
   data={reference:target.reference,response:value,fullRequestTranscriptAvailable:false,providerModelConfirmed:false};issues.push({code:'TESTING_FULL_REQUEST_TRANSCRIPT_NOT_PERSISTED'});
  }else if(target.reference==='EXECUTION_PLAN.json'){
   const value=await store.readTaskJsonReadonly(context.projectId,taskId,target.reference,{signal});invariant(value&&value.schemaVersion===1&&Array.isArray(value.items)&&typeof value.runId==='string','CENTER_DETAIL_UNAVAILABLE','Native testing execution plan is unavailable or invalid.');sources.push({name:target.reference,value});
   invariant((await readList('RUN_INDEX.json','runs')).some(run=>run.runId===value.runId),'TARGET_MISMATCH','Native testing plan does not reference a run in this task.');
   invariant(target.runId===undefined||target.runId===value.runId,'TARGET_MISMATCH','Latest saved testing plan belongs to another selected run.');
   data={document:{reference:target.reference,value,hash:savedRevision(value),hashBasis:'parsed-native-record',acceptedVersionKnown:false}};
  }else{
   const value=await store.readTaskDocumentReadonly(context.projectId,taskId,target.reference,{signal});invariant(value,'CENTER_DETAIL_UNAVAILABLE','Assigned native testing document is not recorded.');sources.push({name:target.reference,value,textDocument:true});data={document:value};
  }
 }else if(section==='overview')data={task,preparation:state.preparation,baselineId:state.baselineId??null,activeVariantId:state.activeVariantId??null,selectedOperation:selected};
 else if(section==='work'){
  const probeScope=!selected?.analysisId&&!selected?.changeId&&(!invocation||invocation.kind==='probe'),plan=probeScope?await store.readTaskJsonReadonly(context.projectId,taskId,'EXECUTION_PLAN.json',{signal}):null;if(probeScope)sources.push({name:'EXECUTION_PLAN.json',value:plan});
  if(plan)invariant(plan.schemaVersion===1&&typeof plan.runId==='string'&&Array.isArray(plan.items),'CENTER_PROVIDER_INVALID','Native testing execution plan is invalid.');else if(probeScope)issues.push({code:'TESTING_EXECUTION_PLAN_NOT_RECORDED'});
  const runs=await readList('RUN_INDEX.json','runs'),selectedRun=selected?.runId??target.runId??task.activeRunId??null,planBelongsToTask=plan?runs.filter(run=>run.runId===plan.runId).length===1:null,planAppliesToSelectedRun=!probeScope?false:selectedRun===null?null:plan?.runId===selectedRun&&planBelongsToTask===true;
  if(plan&&(planBelongsToTask!==true||selectedRun!==null&&planAppliesToSelectedRun!==true))issues.push({code:planBelongsToTask!==true?'TESTING_LATEST_PLAN_RUN_NOT_IN_TASK':'TESTING_LATEST_PLAN_NOT_PROVEN_FOR_SELECTED_RUN'});
  const automatic=probeScope?await readAutomatic(runs):null;automaticRows=automatic?.requests??null;
  data={automaticAnalysisAvailable:probeScope?automatic!==null:null,automaticAnalysisCancelledAt:automatic?.cancelledAt??null,lastAutomaticError:task.lastAutomaticError??null,taskStatus:task.status,selectedDecisionId:task.selectedDecisionId??null,selectedOperation:selected,executionPlan:plan,executionPlanApplicable:probeScope,selectedRunId:selectedRun,planBelongsToTask,planAppliesToSelectedRun,notebookRef:'NOTEBOOK.md',probeQueueRef:'PROBE_QUEUE.md',plansSource:'native-run-analysis-change-records'};pageValues=runs;pageKey='runs';
 }else if(section==='chats'){
  const channel=target.channel??'advisor';invariant(['advisor','collector','analyst','executor'].includes(channel),'TARGET_MISMATCH','Select a native testing role channel.');data={scope:'task',channel,selectedOperation:selected};
  if(channel==='advisor'){pageValues=await readList('CHAT.json','messages');pageKey='messages';}
  else{const [name,field]={collector:['RUN_INDEX.json','runs'],analyst:['ANALYSIS_INDEX.json','analyses'],executor:['CHANGE_INDEX.json','changes']}[channel];pageValues=(await readList(name,field)).filter(row=>row.responseFile&&nativeResponseFile.exec(row.responseFile)?.[1]===channel&&(!selected||['runId','analysisId','changeId'].some(key=>selected[key]&&selected[key]===row[key])));pageKey='turns';}
 }
 else if(section==='changes'){
  const displayList=target.list??'polygon';invariant(['polygon','candidates','applications'].includes(displayList),'TARGET_MISMATCH','Select the exact native polygon or application history.');data={selectedOperation:selected,list:displayList,historyScope:'task-across-operations',baseVariantId:task.baseVariantId??null,activeVariantId:state.activeVariantId??null,fileRecovery:task.fileRecovery??null};
  if(displayList==='polygon'){pageValues=await readList('CHANGE_INDEX.json','changes');pageKey='changes';}
  else{const index=await store.readTaskJsonReadonly(context.projectId,taskId,'APPLICATION_INDEX.json',{signal});sources.push({name:'APPLICATION_INDEX.json',value:index});if(index===null){data.applicationHistoryAvailable=false;data.candidateCount=null;data.applicationCount=null;issues.push({code:'TESTING_APPLICATION_HISTORY_NOT_RECORDED'});pageValues=[];}
   else{invariant(index.schemaVersion===1&&Array.isArray(index.candidates)&&Array.isArray(index.applications),'CENTER_PROVIDER_INVALID','Native application index is invalid.');const rows=index[displayList],id=displayList==='candidates'?'candidateId':'applicationId',seen=new Set();for(const row of rows){invariant(row?.taskId===taskId&&typeof row[id]==='string'&&/^[A-Za-z0-9_-]{1,150}$/.test(row[id])&&!seen.has(row[id]),'TARGET_MISMATCH','Native application history has a foreign or ambiguous task/operation.');seen.add(row[id]);}const runs=await readList('RUN_INDEX.json','runs'),runIds=new Set(runs.map(run=>run.runId));pageValues=rows.map(row=>promotionProjection(row,displayList==='candidates'?'candidate':'application',index.applications,runIds));if(pageValues.some(row=>row.promotionKind==='candidate'&&row.status==='APPLIED'&&!row.applicationReceiptLinked))issues.push({code:'TESTING_CANDIDATE_APPLICATION_RECEIPT_UNCONFIRMED'});if(pageValues.some(row=>!row.sourceRunRecorded))issues.push({code:'TESTING_APPLICATION_SOURCE_RUN_NOT_RECORDED'});data.applicationHistoryAvailable=true;data.candidateCount=index.candidates.length;data.applicationCount=index.applications.length;}
   pageKey='promotions';}
 }
 else if(section==='checks'){data={selectedOperation:selected,subjectScope:'recorded-native-run-dataset-and-variant',currentSourceVerified:false};pageValues=await readList('RUN_INDEX.json','runs');pageKey='runs';}
 else if(section==='materials'){data={selectedOperation:selected,documentReferences:documentRefs.map(reference=>({reference,presence:'not-read'})),datasetReferences:selected?.analysisId?(selected.runIds||[]).map(runId=>({reference:'dataset:'+runId,analysisId:selected.analysisId,runId,presence:'not-read'})):[]};pageValues=await readList('MATERIALS.json','materials');pageKey='materials';}
 else if(section==='errors')data={lastError:task.lastError??null,fileRecovery:task.fileRecovery??null,selectedOperationError:selected?.error??null,lastAutomaticError:task.lastAutomaticError??null,preparationError:state.preparation?.error??null};
 else if(section==='events'){
  data={selectedOperation:selected,historyBasis:'retained-statuses-and-indexed-file-journals',currentSourceVerified:false,fullTransitionHistoryAvailable:false};
  if(target.threadId!==undefined||target.turnId!==undefined)invariant(selected&&(target.threadId===undefined||target.threadId===selected.threadId)&&(target.turnId===undefined||target.turnId===selected.turnId),'TARGET_MISMATCH','Testing event turn needs its exact selected native operation.');
  pageValues=[];const opRows=[];for(const [name,field,eventKind]of [['RUN_INDEX.json','runs','probe'],['ANALYSIS_INDEX.json','analyses','analysis'],['CHANGE_INDEX.json','changes','changes']]){const id={probe:'runId',analysis:'analysisId',changes:'changeId'}[eventKind],seen=new Set();for(const row of await readList(name,field)){invariant(row&&(row.taskId===undefined||row.taskId===taskId)&&typeof row[id]==='string'&&/^[A-Za-z0-9_-]{1,150}$/.test(row[id])&&!seen.has(row[id]),'TARGET_MISMATCH','Testing event status is foreign or ambiguous.');seen.add(row[id]);if(selected&&!['runId','analysisId','changeId'].some(key=>selected[key]&&row[key]===selected[key]))continue;if((target.threadId!==undefined&&target.threadId!==row.threadId)||(target.turnId!==undefined&&target.turnId!==row.turnId))continue;opRows.push({...row,eventKind,eventBasis:'saved-operation-status',timestamp:row.completedAt||row.updatedAt||row.startedAt||row.createdAt||null});}}
  const automatic=await readAutomatic(await readList('RUN_INDEX.json','runs'));data.automaticAnalysisAvailable=automatic!==null;data.automaticAnalysisCancelledAt=automatic?.cancelledAt??null;if(automatic)for(const row of automatic.requests){if(selected&&selected.runId!==row.runId&&!selected.runIds?.includes(row.runId))continue;if(target.threadId!==undefined||target.turnId!==undefined)continue;opRows.push({...row,eventKind:'automatic-analysis',eventBasis:'saved-automatic-queue-status',timestamp:row.queuedAt??null});}
  const index=await store.readTaskJsonReadonly(context.projectId,taskId,'APPLICATION_INDEX.json',{signal});sources.push({name:'APPLICATION_INDEX.json',value:index});const refs=new Map(),add=(journalId,expected)=>{invariant(typeof journalId==='string'&&/^(application|revert|restore)-[a-z0-9-]{1,150}$/i.test(journalId),'TARGET_MISMATCH','Native history has an invalid file-journal reference.');const old=refs.get(journalId);invariant(!old||savedRevision(old)===savedRevision(expected),'TARGET_MISMATCH','Native file journal has ambiguous assignments.');refs.set(journalId,expected);};
  if(index===null)issues.push({code:'TESTING_APPLICATION_HISTORY_NOT_RECORDED'});else{
   invariant(index.schemaVersion===1&&Array.isArray(index.applications)&&Array.isArray(index.candidates),'CENTER_PROVIDER_INVALID','Native application history is invalid.');
   const seen=new Set();for(const app of index.applications){invariant(app?.taskId===taskId&&typeof app.applicationId==='string'&&!seen.has(app.applicationId),'TARGET_MISMATCH','Native file journal application is foreign or ambiguous.');seen.add(app.applicationId);if(selected&&app.runId!==selected.runId)continue;add(app.applicationId,{kind:'promotion-confirm',candidateId:app.candidateId,runId:app.runId});if(app.revertId)add(app.revertId,{kind:'promotion-revert',revertsApplicationId:app.applicationId});}
  }
  const recovery=task.fileRecovery;if(recovery?.journalId&&!selected&&!refs.has(recovery.journalId))add(recovery.journalId,{kind:recovery.kind??null});
  invariant(refs.size<=1000,'CENTER_READ_LIMIT','Native journal reference capture exceeds its bound.');
  journalCaptures=[];for(const [journalId,expected]of refs){const metadata=await store.journalReadonly(context.projectId,taskId,journalId,{sourceRoot:context.sourceRoot,metadataOnly:true,signal});journalCaptures.push({journalId,expected,metadata});}
  const pageRevision=savedRevision([context.projectId,taskId,context.sourceRoot??null,target.runId??null,target.analysisId??null,target.changeId??null,state,sources,invocation,journalCaptures]);
  datasetRevision=pageRevision;
  const invocationEvents=invocation?[{eventKind:'invocation',eventBasis:'saved-invocation-status',...savedFields(invocation,['operationId','kind','state','acceptedAt','updatedAt','completedAt','pauseRequested','cancelRequested','continuation']),timestamp:invocation.updatedAt||invocation.completedAt||invocation.acceptedAt||null}]:[];
  const descriptors=[...invocationEvents,...journalCaptures.map(c=>({eventKind:'file-journal',journalId:c.journalId})),...opRows];const page=savedPage(descriptors,target,pageRevision),items=[];
  for(const row of page.items){if(row.eventKind!=='file-journal'){items.push(row);continue;}const capture=journalCaptures.find(c=>c.journalId===row.journalId);if(!capture.metadata){items.push({...row,eventBasis:'missing-indexed-file-journal',available:false});issues.push({code:'TESTING_INDEXED_FILE_JOURNAL_MISSING',journalId:row.journalId});continue;}
   const saved=await store.journalReadonly(context.projectId,taskId,row.journalId,{sourceRoot:context.sourceRoot,signal}),record=saved?.record;invariant(saved&&saved.sourceRevision===capture.metadata.sourceRevision,'CENTER_READ_CHANGED','Native file journal changed after page capture.');
   for(const [key,value]of Object.entries(capture.expected))if(value!==null&&value!==undefined)invariant(record[key]===value,'TARGET_MISMATCH','Native file journal differs from its indexed assignment.');
   items.push({...record,eventKind:'file-journal',eventBasis:'retained-file-journal',journalId:row.journalId,available:true,timestamp:record.updatedAt||record.committedAt||record.createdAt||null,sourceRevision:saved.sourceRevision,journalHash:saved.sha256});
  }

  pageValues=null;data.events={...page,items};issues.push({code:'TESTING_COMPLETE_TRANSITIONS_AND_UNINDEXED_JOURNALS_NOT_AVAILABLE'});
 }
 else if(section==='result'){
  data={status:task.status,lastAnalysisId:task.lastAnalysisId??null,selectedDecisionId:task.selectedDecisionId??null,selectedOperation:selected,currentSourceVerified:false};
  pageValues=[];for(const [name,field]of [['RUN_INDEX.json','runs'],['ANALYSIS_INDEX.json','analyses'],['CHANGE_INDEX.json','changes']])pageValues.push(...await readList(name,field));
  const applicationIndex=await store.readTaskJsonReadonly(context.projectId,taskId,'APPLICATION_INDEX.json',{signal});sources.push({name:'APPLICATION_INDEX.json',value:applicationIndex});
  if(applicationIndex===null)issues.push({code:'TESTING_APPLICATION_HISTORY_NOT_RECORDED'});else{invariant(applicationIndex.schemaVersion===1&&Array.isArray(applicationIndex.candidates)&&Array.isArray(applicationIndex.applications),'CENTER_PROVIDER_INVALID','Native application index is invalid.');const runs=new Set(pageValues.filter(row=>typeof row.runId==='string').map(row=>row.runId));for(const [field,id,promotionKind]of [['candidates','candidateId','candidate'],['applications','applicationId','application']]){const seen=new Set();for(const row of applicationIndex[field]){invariant(row?.taskId===taskId&&typeof row[id]==='string'&&/^[A-Za-z0-9_-]{1,150}$/.test(row[id])&&!seen.has(row[id]),'TARGET_MISMATCH','Native application result is foreign or ambiguous.');seen.add(row[id]);const sourceRunRecorded=runs.has(row.runId);const projection=promotionProjection(row,promotionKind,applicationIndex.applications,runs);pageValues.push(projection);if(promotionKind==='candidate'&&row.status==='APPLIED'&&!projection.applicationReceiptLinked)issues.push({code:'TESTING_CANDIDATE_APPLICATION_RECEIPT_UNCONFIRMED'});if(!sourceRunRecorded)issues.push({code:'TESTING_APPLICATION_SOURCE_RUN_NOT_RECORDED'});}}}
  const at=row=>String(row.revertedAt||row.appliedAt||row.completedAt||row.updatedAt||row.startedAt||row.createdAt||'');pageValues.sort((a,b)=>at(b).localeCompare(at(a))||String(a.applicationId||a.candidateId||a.changeId||a.analysisId||a.runId||'').localeCompare(String(b.applicationId||b.candidateId||b.changeId||b.analysisId||b.runId||'')));pageKey='operations';
 }
 else if(section==='settings'){data={future:task.settings??null,historical:selected?.settingsSnapshot??null,providerModelConfirmed:false};if(!selected?.settingsSnapshot)issues.push({code:'TESTING_SELECT_OPERATION_FOR_HISTORICAL_SETTINGS'});}
 else if(section==='statistics'){
  invariant(target.channel===undefined||['all','advisor','collector','analyst','executor'].includes(target.channel),'TARGET_MISMATCH','Select a native testing role for statistics.');
  const links=selected?[selected]:[],unique=new Map();if(!selected)for(const [name,field]of [['CHAT.json','messages'],['RUN_INDEX.json','runs'],['ANALYSIS_INDEX.json','analyses'],['CHANGE_INDEX.json','changes']])links.push(...await readList(name,field));
  for(const link of links){if(!link.responseFile)continue;const match=nativeResponseFile.exec(link.responseFile);invariant(match,'CENTER_PROVIDER_INVALID','Native testing history has an invalid response reference.');if(target.channel&&target.channel!=='all'&&target.channel!==match[1])continue;const old=unique.get(link.responseFile);invariant(!old||(!old.threadId||!link.threadId||old.threadId===link.threadId)&&(!old.turnId||!link.turnId||old.turnId===link.turnId),'CENTER_PROVIDER_INVALID','Native testing history links disagree on turn identity.');unique.set(link.responseFile,{...old,...link,threadId:link.threadId||old?.threadId,turnId:link.turnId||old?.turnId});}
  const metadata=[...unique.values()].filter(link=>(target.threadId===undefined||link.threadId===target.threadId)&&(target.turnId===undefined||link.turnId===target.turnId));
  if(target.threadId!==undefined||target.turnId!==undefined)invariant(metadata.length>0,'TARGET_MISMATCH','Exact native testing turn was not recorded in this selection.');
  const page=savedPage(metadata,target,savedRevision([context.projectId,taskId,context.sourceRoot??null,target.runId??null,target.analysisId??null,target.changeId??null,state,sources,target.threadId??null,target.turnId??null])),expectedTurns=[],samples=[],turns=[];
  for(const link of page.items){const value=await store.readTaskJsonReadonly(context.projectId,taskId,link.responseFile,{signal});sources.push({name:link.responseFile,value});const role=nativeResponseFile.exec(link.responseFile)[1];invariant(value&&value.role===role&&(!link.threadId||value.threadId===link.threadId)&&(!link.turnId||value.turnId===link.turnId),'CENTER_PROVIDER_INVALID','Native testing usage response belongs to another role or turn.');
   const pair={projectId:context.projectId,threadId:value.threadId,turnId:value.turnId};if(pair.threadId&&pair.turnId){expectedTurns.push(pair);if(value.usage?.counterBasis==='explicit-last'||value.usage?.last&&value.usage.counterBasis===undefined)samples.push({...pair,usage:value.usage,recordedAt:value.createdAt,source:'native-testing-role-response'});}else issues.push({code:'TESTING_SAVED_RESPONSE_HAS_NO_TURN_IDENTITY',reference:link.responseFile});
   turns.push({...savedFields(value,['role','threadId','turnId','createdAt','modelId','reasoningEffort']),reference:link.responseFile});
  }
  if(target.threadId!==undefined||target.turnId!==undefined)responseIdentity=savedFields(target,['threadId','turnId']);
  data={usage:aggregateNativeTurnUsage({expectedTurns,samples,sourceComplete:false}),turns:{...page,items:turns},scope:'returned-native-response-page',spendTotal:null,providerModelConfirmed:false,selectedOperation:selected?savedFields(selected,['runId','analysisId','changeId','threadId','turnId','createdAt','startedAt','completedAt','modelId','reasoningEffort']):null};issues.push({code:'TESTING_FULL_TURN_USAGE_HISTORY_UNKNOWN'});
 }
 else throw Object.assign(new Error('Unknown native testing section.'),{code:'CENTER_SECTION_UNAVAILABLE'});
 const sourceRevision=savedRevision([context.projectId,taskId,context.sourceRoot??null,target.runId??null,target.analysisId??null,target.changeId??null,state,sources,...(invocation?[invocation]:[]),...(datasetRevision?[datasetRevision]:[])]);if(pageValues)data[pageKey]=savedPage(pageValues,target,sourceRevision);if(automaticRows!==null&&section==='work')data.automaticRequests=automaticRows.filter(row=>data.runs.items.some(run=>run.runId===row.runId));
 for(const source of sources)invariant(savedRevision(source.value)===savedRevision(await (source.textDocument?store.readTaskDocumentReadonly(context.projectId,taskId,source.name,{signal}):store.readTaskJsonReadonly(context.projectId,taskId,source.name,{signal}))),'CENTER_READ_CHANGED','Native testing records changed during read.');
 if(journalCaptures)for(const capture of journalCaptures)invariant(savedRevision(capture.metadata)===savedRevision(await store.journalReadonly(context.projectId,taskId,capture.journalId,{sourceRoot:context.sourceRoot,metadataOnly:true,signal})),'CENTER_READ_CHANGED','Native file journal changed before the page reply.');
 invariant(savedRevision(state)===savedRevision(await store.readReadonly(context.projectId,{signal})),'CENTER_READ_CHANGED','Native testing task state changed during read.');
 if(invocation)invariant(savedRevision(invocation)===savedRevision(await readTestingInvocationReadonly({store,context,target})),'CENTER_READ_CHANGED','Native testing invocation changed during read.');
 return {projectId:context.projectId,nativeProjectId:context.projectId,ownerType:'experimental-testing',nativeKind:'testing-task',ownerId:taskId,taskId,...(invocation?{operationId:invocation.operationId,nativeInvocationOwnerId:invocation.ownerId}:{}),...(selected?savedFields(selected,['runId','analysisId','changeId','threadId','turnId']):{}),...responseIdentity,...(target.reference!==undefined?{reference:target.reference}:{}),section,data:{...data,...(invocation?{invocation:savedFields(invocation,['operationId','kind','state','continuation','pauseRequested','cancelRequested'])}:{})},sourceRevision,coverage:{complete:!issues.length,issues,source:'native-testing-task'}};
}
module.exports={readTestingSection,readTestingInvocationReadonly};
