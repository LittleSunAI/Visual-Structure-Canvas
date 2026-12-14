"use strict";
// Pure foundation, NOT registered with the native worker/queue yet. It plans
// explicit URLs for the existing receive caches; it performs no RPC, IO, ACK,
// download, assignment, model admission or full-cycle release.
const {invariant}=require('../multi-project/errors'),{clone,safeId,fingerprint}=require('./contracts'),{receiveRequest,validateReceiveTargets}=require('./receive-request');
const object=value=>value&&typeof value==='object'&&!Array.isArray(value);
const keys=(value,allowed)=>object(value)&&Object.keys(value).every(key=>allowed.includes(key));
function searchReceiveRequest(payload){
 invariant(keys(payload,['method','searches'])&&['link','file'].includes(payload.method)&&Array.isArray(payload.searches)&&payload.searches.length>0&&payload.searches.length<=100,'CONTENT_SEARCH_REQUEST_INVALID','Choose link/file and explicit bounded search destinations.');
 const searches=payload.searches.map(search=>{
  invariant(keys(search,['query','type','scope','title','usage'])&&typeof search.query==='string'&&search.query.trim()&&search.query.length<=4000&&!search.query.includes('\0')&&['text','image','audio','video'].includes(search.type),'CONTENT_SEARCH_REQUEST_INVALID','Search needs its captured query/type, not source paths or model configuration.');
  for(const key of ['title','usage'])invariant(search[key]===undefined||typeof search[key]==='string'&&search[key].length<=2048,'CONTENT_SEARCH_REQUEST_INVALID','Search labels must remain bounded.');
  const scope=search.scope,field={material:'materialId',group:'groupId',new:'instructionId'}[scope?.kind];
  invariant(keys(scope,['kind',...(field?[field]:[])])&&['task','material','group','new'].includes(scope.kind),'CONTENT_SEARCH_REQUEST_INVALID','Automatic search has an explicit native task or destination.');if(field)safeId(scope[field]);
  return clone(search);
 });return {method:payload.method,searches};
}
function canonicalUrl(url){try{return receiveRequest({method:'link',items:[{url,type:'text'}]}).items[0].url;}catch{return null;}}
function observedSearchUrls(items){
 invariant(Array.isArray(items),'CONTENT_SEARCH_EVIDENCE_INVALID','Use the actual native turn items, never model summary URLs.');
 const found=new Set(),opened=new Set();
 for(const item of items){
  if(item?.type!=='webSearch'||item.status!==undefined&&item.status!=='completed')continue;
  if(item.action?.type==='search')for(const result of item.results||[]){if(result.type!=='text_result'||!/^turn\d+search\d+$/u.test(result.ref_id||''))continue;const url=canonicalUrl(result.url);if(url)found.add(url);}
  else for(const result of item.results||[])if(result.type==='text_result'&&/^turn\d+view\d+$/u.test(result.ref_id||'')){const url=canonicalUrl(result.url);if(url&&(item.action?.type!=='openPage'||canonicalUrl(item.action.url)===url))opened.add(url);}
 }
 return [...found].filter(url=>opened.has(url));
}
function validateSearchInvocation({input,operation,receipt,nativeTurn},{requireComplete=true}={}){
 const request=searchReceiveRequest(input?.receiving),projectId=safeId(input.projectId),taskId=safeId(input.taskSnapshot?.id),operationId=safeId(input.request?.binding?.operationId);
 invariant(operation?.id===operationId&&operation.projectId===projectId&&operation.taskId===taskId&&operation.type==='receive'&&operation.status==='running'&&!operation.controlRequest&&!operation.resultRef&&operation.inputHash===fingerprint(input)&&input.request.type==='receive'&&input.request.projectId===projectId&&input.request.taskId===taskId,'CONTENT_SEARCH_TARGET_MISMATCH','Search selection belongs to its current frozen native receive owner.');
 invariant(receipt?.schemaVersion==='ContentNativeTurnReceipt.v1'&&receipt.projectId===projectId&&receipt.taskId===taskId&&receipt.operationId===operationId&&receipt.inputHash===operation.inputHash&&receipt.id===operation.turn?.id&&receipt.role==='analyst'&&operation.turn.role==='analyst'&&operation.turn.startRequested===true&&operation.turn.threadId===receipt.native?.threadId&&operation.turn.turnId===receipt.native?.turnId&&Boolean(input.roleAssignments?.analyst?.promptRef)&&fingerprint(receipt)===operation.turn.receiptRef?.hash&&fingerprint(receipt.promptRef)===fingerprint(input.roleAssignments?.analyst?.promptRef)&&receipt.native?.status==='completed'&&receipt.native.nativeTerminalConfirmed===true&&['complete','continue'].includes(receipt.result?.structuredOutput?.outcome)&&(!requireComplete||receipt.result.structuredOutput.outcome==='complete')&&nativeTurn?.status==='completed'&&nativeTurn.threadId===receipt.native.threadId&&nativeTurn.id===receipt.native.turnId,'CONTENT_SEARCH_EVIDENCE_INVALID','Only the exact completed native search invocation can freeze receive URLs.');
 validateReceiveTargets({items:request.searches},input.taskSnapshot,input.instructions||[]);
 return {request,projectId,taskId,operationId};
}
function resolvedSearchReceiveRequest({input,operation,receipt,nativeTurn,choices}){
 const {request}=validateSearchInvocation({input,operation,receipt,nativeTurn});
 const urls=new Set(observedSearchUrls(nativeTurn.items)),seen=new Set(),covered=new Set();
 invariant(Array.isArray(choices)&&choices.length>0&&choices.length<=100,'CONTENT_SEARCH_CHOICES_INVALID','Choose a bounded batch; waiting or partial results are not a full search.');
 const items=choices.map(choice=>{
  invariant(keys(choice,['searchIndex','url'])&&Number.isSafeInteger(choice.searchIndex)&&choice.searchIndex>=0&&choice.searchIndex<request.searches.length,'CONTENT_SEARCH_CHOICES_INVALID','A model cannot change captured type, method, destination, query or paths.');
  const url=canonicalUrl(choice.url),key=choice.searchIndex+':'+url;invariant(url&&urls.has(url)&&!seen.has(key),'CONTENT_SEARCH_EVIDENCE_INVALID','Each chosen address must occur in native search and opened-page evidence without duplicate selection.');seen.add(key);covered.add(choice.searchIndex);
  const {query,...destination}=request.searches[choice.searchIndex];return {...destination,url};
 });invariant(covered.size===request.searches.length,'CONTENT_SEARCH_INCOMPLETE','Do not call an uncovered destination a finished search.');return receiveRequest({method:request.method,items});
}
module.exports={searchReceiveRequest,observedSearchUrls,resolvedSearchReceiveRequest,validateSearchInvocation};
