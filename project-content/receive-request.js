"use strict";
const {invariant}=require('../multi-project/errors'),{clone,safeId}=require('./contracts');
// Request capture only. A canonical URL is neither downloaded bytes nor an
// available resource. The native receive worker must publish actual evidence.
function receiveRequest(payload){
 invariant(payload&&typeof payload==='object'&&!Array.isArray(payload),'CONTENT_RECEIVE_REQUEST_INVALID','Receive needs an explicit method and addressed resources.');
 invariant(payload.method!=='generate','CONTENT_PREPARATION_MEDIA_UNAVAILABLE','Media generation has no connected native provider yet.');
 invariant(Object.keys(payload).every(k=>['method','items'].includes(k))&&['link','file'].includes(payload.method)&&Array.isArray(payload.items)&&payload.items.length>0&&payload.items.length<=100,'CONTENT_RECEIVE_REQUEST_INVALID','Choose link or file and between 1 and 100 resources.');
 const items=payload.items.map(item=>{
  invariant(item&&typeof item==='object'&&!Array.isArray(item)&&Object.keys(item).every(k=>['url','type','title','usage','scope'].includes(k))&&['text','image','audio','video'].includes(item.type)&&typeof item.url==='string'&&item.url.length<=8192&&!/[\u0000-\u0020\u007f]/u.test(item.url),'CONTENT_RECEIVE_REQUEST_INVALID','Resource needs its HTTP(S) address and selected type, not a filesystem path or binary payload.');
  let url;try{url=new URL(item.url);}catch(_){invariant(false,'CONTENT_RECEIVE_REQUEST_INVALID','Resource URL is invalid.');}
  invariant(['http:','https:'].includes(url.protocol)&&Boolean(url.hostname)&&!url.username&&!url.password,'CONTENT_RECEIVE_REQUEST_INVALID','Only explicit HTTP(S) URLs without embedded credentials are supported.');
  for(const key of ['title','usage'])invariant(item[key]===undefined||typeof item[key]==='string'&&item[key].length<=2048,'CONTENT_RECEIVE_REQUEST_INVALID','Resource labels must remain bounded.');
  if(item.scope!==undefined){const scope=item.scope,key={material:'materialId',group:'groupId',new:'instructionId'}[scope?.kind];invariant(scope&&typeof scope==='object'&&!Array.isArray(scope)&&['task','material','group','new'].includes(scope.kind)&&Object.keys(scope).every(k=>k==='kind'||k===key),'CONTENT_RECEIVE_REQUEST_INVALID','Automatic assignment must address this task, material, group or new instruction.');if(key)safeId(scope[key]);}
  return clone({...item,url:url.href});
 });
 return {method:payload.method,items};
}
function validateReceiveTargets(receiving,task,instructions){
 for(const item of receiving.items){const scope=item.scope;if(!scope||scope.kind==='task')continue;
  const valid=scope.kind==='new'?instructions.some(i=>i.id===scope.instructionId&&i.scope?.kind==='new'):scope.kind==='group'?task.groups.some(g=>g.id===scope.groupId):task.selectedMaterialIds.includes(scope.materialId)||task.groups.some(g=>g.materialIds?.includes(scope.materialId));
  invariant(valid,'CONTENT_RECEIVE_TARGET_MISSING','Received resource must target an existing destination of this task; leave it unassigned when no destination is known.');
 }
}
module.exports={receiveRequest,validateReceiveTargets};
