'use strict';
const path=require('node:path');
const {AuthoredMapJob}=require('./authored-map-job'),{AuthoredResponseStore}=require('./authored-response-store'),{AuthoredSettingsStore,defaultAuthoredSettings}=require('./authored-settings'),{HistoryStore}=require('./history-store');
const {invariant}=require('../multi-project/errors'),{savedRevision,savedFields,savedPage}=require('../multi-project/control-center-read-utils');
const {aggregateNativeTurnUsage}=require('../multi-project/control-center-usage');
async function readImplementationMapSection({context,target}){
 const {signal,section}=target,legacy=target.nativeKind==='legacy-map-session';
 invariant(legacy||target.nativeKind==='authored-map-session','TARGET_MISMATCH','Exact native implementation map kind is required.');
 invariant(target.sessionId===undefined||target.sessionId===target.ownerId,'TARGET_MISMATCH','Native map session target differs.');
 for(const key of ['threadId','turnId'])if(target[key]!==undefined)invariant(typeof target[key]==='string'&&target[key]&&target[key].length<=250&&!/[\r\n\0]/u.test(target[key]),'TARGET_MISMATCH','Exact native map turn identity is invalid.');
 const history=new HistoryStore({projectId:context.projectId,storeRoot:path.join(context.canvasStoreRoot,'implementation-map','history')});
 const load=async()=>legacy?(await history.read({signal})).find(item=>item.sessionId===target.ownerId)??null:AuthoredMapJob.readReadonly({projectId:context.projectId,storeRoot:context.canvasStoreRoot,signal});
 const source=await load();invariant(source?.sessionId===target.ownerId,'CENTER_DETAIL_UNAVAILABLE','Native map session is absent or no longer retained.');
 const session=legacy?source.payload:source,sourceRevision=savedRevision(source),issues=[],page=values=>savedPage(values??[],target,savedRevision([context.projectId,context.canvasStoreRoot,source.sessionId,legacy,sourceRevision,target.reference??null,target.threadId??null,target.turnId??null])),run=session.runState??{},savedStatus=session.status??(legacy&&session.error?'FAILED':session.result?.status??null);let data;
 const calls=run.authoringJournal?Object.entries(run.authoringJournal.calls||{}).map(([id,value])=>({id,...value})):session.result?.roleResponses??[];
 invariant(Array.isArray(calls)&&calls.every(call=>typeof call?.id==='string')&&new Set(calls.map(call=>call.id)).size===calls.length,'CENTER_PROVIDER_INVALID','Native map role references are invalid.');
 let turnSelectionVerified=false;
 if(section==='overview')data={session:{...savedFields(session,['sessionId','commandId','command','status','stage','startedAt','updatedAt','finishedAt','progress','error']),...(legacy?{status:savedStatus}:{})},selectedCount:Array.isArray(session.selectedIds)?session.selectedIds.length:null,nativeResult:session.result?Object.fromEntries(Object.entries(session.result).filter(([key])=>key!=='roleResponses')):null,channels:[...new Set(calls.map(call=>call.role).filter(role=>typeof role==='string'&&role))].map(id=>({id}))};
 else if(section==='work'){data={stage:session.stage??null,progress:session.progress??null,codeFingerprint:run.codeFingerprint??null,priorDigest:run.priorDigest??null,threads:run.authoringJournal?.threads??session.result?.threadIds??null,calls:page(calls.map(call=>savedFields(call,['id','role','status','dispatchState','threadId','turnId','invalidOutput','priorCompletedTurns']))),plan:null};issues.push({code:'MAP_FULL_NATIVE_PLAN_NOT_PERSISTED'});}
 else if(section==='chats'){
  invariant(target.channel===undefined||typeof target.channel==='string'&&calls.some(call=>call.role===target.channel),'TARGET_MISMATCH','Native map role is not recorded.');
  invariant(target.reference===undefined||typeof target.reference==='string'&&calls.some(call=>call.id===target.reference&&(target.channel===undefined||call.role===target.channel)),'TARGET_MISMATCH','Native map call is not recorded in this role.');
  const selected=page(calls.filter(call=>(target.channel===undefined||call.role===target.channel)&&(target.reference===undefined||call.id===target.reference)&&(target.threadId===undefined||call.threadId===target.threadId)&&(target.turnId===undefined||call.turnId===target.turnId))),responses=new AuthoredResponseStore(path.join(context.canvasStoreRoot,'implementation-map','authoring-responses'));
  if(target.threadId!==undefined||target.turnId!==undefined){invariant(selected.items.length>0,'TARGET_MISMATCH','Native map turn is not recorded in this selection.');turnSelectionVerified=true;}
  data={...selected,items:[]};for(const call of selected.items){const value=savedFields(call,['id','role','status','dispatchState','threadId','turnId','invalidOutput']);for(const field of ['response','previousResponse'])if(call[field]){const answer=await responses.loadReadonly(call[field],{signal});if(field==='response')invariant((!call.threadId||answer.threadId===call.threadId)&&(!call.turnId||answer.turnId===call.turnId),'CENTER_PROVIDER_INVALID','Native map answer belongs to another turn.');value[field]=answer;}data.items.push(value);}issues.push({code:'MAP_SAVED_RESPONSES_NOT_FULL_THREAD_INPUT_HISTORY'});
 }else if(section==='checks'){
  const reviews=page(calls.filter(call=>/^(outline-reviewer|chapter-reviewer-.+|technical-auditor-.+|editorial-auditor-.+|outlineReviewer|chapterReviewer|technicalAuditor|editorialAuditor)$/u.test(call.role||''))),responses=new AuthoredResponseStore(path.join(context.canvasStoreRoot,'implementation-map','authoring-responses'));
  data={nativeResult:session.result??null,receipt:session.result?.receipt??null,currentSourceVerified:false,reviews:{...reviews,items:[]}};
  for(const call of reviews.items){const item=savedFields(call,['id','role','status','dispatchState','threadId','turnId','invalidOutput']);if(call.response){item.response=await responses.loadReadonly(call.response,{signal});invariant((!call.threadId||item.response.threadId===call.threadId)&&(!call.turnId||item.response.turnId===call.turnId),'CENTER_PROVIDER_INVALID','Native map review belongs to another turn.');}else issues.push({code:'MAP_ROLE_REVIEW_RESPONSE_NOT_RECORDED'});data.reviews.items.push(item);}
  if(!session.result)issues.push({code:'MAP_CHECK_RESULT_NOT_RECORDED'});issues.push({code:'MAP_SAVED_ROLE_REVIEWS_NOT_FINAL_SOURCE_ACCEPTANCE'});
 }
 else if(section==='materials'){
  const receipt=session.result?.receipt??session.result,hasPublication=!legacy&&session.status==='SUCCEEDED'&&receipt?.implementationSemanticRevision&&receipt?.implementationDigest;
  data={selectedIds:Array.isArray(session.selectedIds)?hasPublication?savedPage(session.selectedIds,{...target,cursor:null},sourceRevision):page(session.selectedIds):null,codeFingerprint:run.codeFingerprint??null,priorDigest:run.priorDigest??null,published:null};
  if(hasPublication){
    data.published=await new (require('../canvas-addressed/canvas-repository').CanvasRepository)({storeRoot:context.canvasStoreRoot}).readPublishedImplementationMaterialsReadonly({projectId:context.projectId,sessionId:source.sessionId,semanticRevision:receipt.implementationSemanticRevision,digest:receipt.implementationDigest,target}).catch(error=>{const code=({project_mismatch:'TARGET_MISMATCH',revision_conflict:'CENTER_READ_CHANGED',resource_limit_exceeded:'CENTER_READ_LIMIT',entity_unavailable:'CENTER_DETAIL_UNAVAILABLE'})[error.code];if(code)throw Object.assign(new Error(error.message),{code});throw error;});
    if(data.published.document?.truncated)issues.push({code:'MAP_PUBLISHED_DOCUMENT_TEXT_PARTIAL'});
  }else {invariant(target.reference===undefined,'CENTER_DETAIL_UNAVAILABLE','No exact published material is retained for this session.');issues.push({code:'MAP_PUBLICATION_NOT_RECORDED'});}
  issues.push({code:'MAP_FULL_INPUT_SNAPSHOT_NOT_PERSISTED'});
 }
 else if(section==='changes'){data={nativeResult:session.result??null,changedFiles:null};issues.push({code:'MAP_FULL_CHANGED_FILE_INVENTORY_NOT_CONNECTED'});}
 else if(section==='errors')data={error:session.error??null,lastFailure:session.lastFailure??null,invalidOutputs:page(calls.filter(call=>call.invalidOutput).map(call=>savedFields(call,['id','role','threadId','turnId','invalidOutput'])))};
 else if(section==='result')data={result:session.result??null,error:session.error??null,lastFailure:session.lastFailure??null,status:savedStatus,currentSourceVerified:false};
 else if(section==='settings'){
  const settings=new AuthoredSettingsStore({projectId:context.projectId,storeRoot:context.canvasStoreRoot}),futureState=legacy?null:await settings.readReadonlyState({signal}),future=futureState?.settings??null;data={historical:session.settings??null,legacyModel:session.model??null,future:legacy?null:future??defaultAuthoredSettings(),futureSource:legacy?'unavailable':future?'saved-native-settings':'current-native-defaults',futureRevision:legacy?null:futureState?.settingsRevision??0,providerModelConfirmed:false};
  if(!legacy)invariant(savedRevision(futureState)===savedRevision(await settings.readReadonlyState({signal})),'CENTER_READ_CHANGED','Native map future settings changed during read.');if(!session.settings||legacy&&!future)issues.push({code:'MAP_SETTINGS_SNAPSHOT_OR_FUTURE_NOT_RECORDED'});
 }else if(section==='events'){
  const facts=[];if(session.startedAt)facts.push({kind:'session-started',at:session.startedAt,command:session.command});
  const at=session.finishedAt??session.updatedAt;if(at)facts.push({kind:'saved-state',at,status:savedStatus,stage:session.stage??null,progress:session.progress??null});
  if(session.lastFailure?.recordedAt)facts.push({kind:'saved-failure',at:session.lastFailure.recordedAt,error:session.lastFailure.code??session.error??null,stage:session.lastFailure.stage??null});
  data={...page(facts.sort((a,b)=>a.at.localeCompare(b.at))),source:'saved-native-session-checkpoints'};issues.push({code:'MAP_FULL_EVENT_HISTORY_NOT_CONNECTED'});
 }
 else if(section==='statistics'){
  invariant(target.channel===undefined||typeof target.channel==='string'&&calls.some(call=>call.role===target.channel),'TARGET_MISMATCH','Native map role is not recorded.');
  const selected=page(calls.filter(call=>(target.channel===undefined||call.role===target.channel)&&(target.threadId===undefined||call.threadId===target.threadId)&&(target.turnId===undefined||call.turnId===target.turnId))),responses=new AuthoredResponseStore(path.join(context.canvasStoreRoot,'implementation-map','authoring-responses')),expectedTurns=[],samples=[];
  if(target.threadId!==undefined||target.turnId!==undefined){invariant(selected.items.length>0,'TARGET_MISMATCH','Native map turn is not recorded in this selection.');turnSelectionVerified=true;}
  for(const call of selected.items){if(call.threadId&&call.turnId)expectedTurns.push({projectId:context.projectId,threadId:call.threadId,turnId:call.turnId});for(const field of ['response','previousResponse'])if(call[field]){const answer=await responses.loadReadonly(call[field],{signal});if(field==='response')invariant((!call.threadId||answer.threadId===call.threadId)&&(!call.turnId||answer.turnId===call.turnId),'CENTER_PROVIDER_INVALID','Native map usage belongs to another turn.');if(!answer.threadId||!answer.turnId)continue;const pair={projectId:context.projectId,threadId:answer.threadId,turnId:answer.turnId};expectedTurns.push(pair);if(answer.usage?.counterBasis==='explicit-last'||answer.usage?.last&&answer.usage.counterBasis===undefined)samples.push({...pair,usage:answer.usage,source:'native-authored-map-answer'});}}
  data={legacyRecordedUsage:session.tokenUsage??null,usage:legacy?null:aggregateNativeTurnUsage({expectedTurns,samples,sourceComplete:false}),turns:{...selected,items:selected.items.map(call=>savedFields(call,['id','role','status','dispatchState','threadId','turnId','priorCompletedTurns']))},scope:'returned-saved-native-role-page',spendTotal:null,providerModelConfirmed:false};issues.push({code:'MAP_FULL_TURN_USAGE_HISTORY_UNKNOWN'});
 }
 else throw Object.assign(new Error('Unknown native map section.'),{code:'CENTER_SECTION_UNAVAILABLE'});
 invariant(sourceRevision===savedRevision(await load()),'CENTER_READ_CHANGED','Native map session changed during section read.');
 return {projectId:context.projectId,nativeProjectId:context.projectId,ownerType:'implementation-map',nativeKind:target.nativeKind,ownerId:source.sessionId,sessionId:source.sessionId,...(turnSelectionVerified?savedFields(target,['threadId','turnId']):{}),...(['chats','materials'].includes(section)&&target.reference!==undefined?{reference:target.reference}:{}),section,data,sourceRevision,coverage:{complete:!issues.length,issues,source:legacy?'native-legacy-map-history':'native-authored-map-session'}};
}
module.exports={readImplementationMapSection};
