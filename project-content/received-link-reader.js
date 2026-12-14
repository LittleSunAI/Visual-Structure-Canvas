"use strict";
const http=require('node:http'),https=require('node:https'),{invariant}=require('../multi-project/errors'),{receiveRequest}=require('./receive-request');
const canonical=(url,type)=>receiveRequest({method:'link',items:[{url,type}]}).items[0].url;
function validateLinkEvidence(item,value){
 const source=canonical(item.url,item.type);invariant(value?.schemaVersion==='ContentReceiveLinkEvidence.v1'&&value.requestedUrl===source&&value.method==='HEAD'&&Number.isSafeInteger(value.status)&&value.status>=200&&value.status<300&&typeof value.contentType==='string'&&value.contentType.length<=2048&&(value.resourceByteLength===null||Number.isSafeInteger(value.resourceByteLength)&&value.resourceByteLength>=0)&&typeof value.checkedAt==='string'&&Number.isFinite(Date.parse(value.checkedAt))&&value.available===true&&value.downloaded===false&&value.formatValidated===false&&value.semanticReviewed===false&&Array.isArray(value.redirects)&&value.redirects.length<=5,'CONTENT_RECEIVE_LINK_CHANGED','Link evidence proves addressed HEAD availability only, never downloaded bytes, embedding or quality.');
 let current=source;const seen=new Set([source]);for(const step of value.redirects){invariant(step?.from===current&&[301,302,303,307,308].includes(step.status)&&step.to===canonical(step.to,item.type)&&!seen.has(step.to)&&!(new URL(current).protocol==='https:'&&new URL(step.to).protocol==='http:'),'CONTENT_RECEIVE_LINK_CHANGED','Link redirect chain changed its addressed source.');current=step.to;seen.add(current);}
 invariant(value.finalUrl===current,'CONTENT_RECEIVE_LINK_CHANGED','Final link differs from its observed redirects.');return value;
}
async function readReceivedLink({item,validate,signal=null,timeoutMs=30000}){
 const source=receiveRequest({method:'link',items:[item]}).items[0];invariant(typeof validate==='function'&&Number.isSafeInteger(timeoutMs)&&timeoutMs>0&&timeoutMs<=120000,'CONTENT_RECEIVE_BOUNDARY_REQUIRED','Link availability needs a native guard and bounded deadline.');
 const check=()=>{invariant(!signal?.aborted,'OPERATION_STOPPED','Link check stopped.');const owner=validate();if(owner&&typeof owner.then==='function'){Promise.resolve(owner).catch(()=>{});invariant(false,'CONTENT_RECEIVE_GUARD_ASYNC','Use a synchronous native guard at network boundaries.');}};
 const start=Date.now(),redirects=[];let current=source.url;for(;;){check();const left=timeoutMs-(Date.now()-start);invariant(left>0,'CONTENT_RECEIVE_TIMEOUT','Link check exceeded its deadline.');const value=await requestHead(current,{check,signal,timeoutMs:left});check();
  if(value.redirect){invariant(redirects.length<5,'CONTENT_RECEIVE_REDIRECT_LIMIT','Link redirect limit reached.');const next=canonical(new URL(value.redirect,current).href,source.type);invariant(next!==current&&!redirects.some(s=>s.from===next),'CONTENT_RECEIVE_REDIRECT_LOOP','Link redirect loop.');invariant(!(new URL(current).protocol==='https:'&&new URL(next).protocol==='http:'),'CONTENT_RECEIVE_REDIRECT_DOWNGRADE','HTTPS link cannot silently downgrade.');redirects.push({from:current,to:next,status:value.status});current=next;continue;}
  const evidence={schemaVersion:'ContentReceiveLinkEvidence.v1',requestedUrl:source.url,finalUrl:current,method:'HEAD',redirects,status:value.status,contentType:value.contentType,resourceByteLength:value.resourceByteLength,checkedAt:new Date().toISOString(),available:true,downloaded:false,formatValidated:false,semanticReviewed:false};return validateLinkEvidence(source,evidence);
 }
}
function requestHead(url,{check,signal,timeoutMs}){
 return new Promise((resolve,reject)=>{
  let request,response,result,error;const fail=cause=>{if(error)return;error=cause;response?.destroy();request?.destroy();},abort=()=>fail(Object.assign(new Error('Link check stopped.'),{code:'OPERATION_STOPPED'})),timer=setTimeout(()=>fail(Object.assign(new Error('Link check timed out.'),{code:'CONTENT_RECEIVE_TIMEOUT'})),timeoutMs);timer.unref?.();
  const finish=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);if(error)reject(error);else if(result)resolve(result);else reject(Object.assign(new Error('Link closed without complete availability evidence.'),{code:'CONTENT_RECEIVE_INCOMPLETE'}));};
  try{check();request=(new URL(url).protocol==='https:'?https:http).request(url,{method:'HEAD',agent:false,headers:{'Accept-Encoding':'identity','User-Agent':'Canvas-Content-Link/1'}},incoming=>{
    response=incoming;try{check();const status=response.statusCode;if([301,302,303,307,308].includes(status)){invariant(typeof response.headers.location==='string'&&response.headers.location.length<=8192,'CONTENT_RECEIVE_URL_INVALID','Link redirect needs a bounded address.');result={redirect:response.headers.location,status};response.destroy();request.destroy();return;}
     invariant(status>=200&&status<300,'CONTENT_RECEIVE_HTTP_FAILED','Link did not return successful HEAD availability.',{status});const declared=response.headers['content-length'];invariant(declared===undefined||/^\d+$/u.test(declared)&&Number.isSafeInteger(Number(declared)),'CONTENT_RECEIVE_LINK_LENGTH_INVALID','Link size header is not an exact bounded integer.');result={status,contentType:String(response.headers['content-type']||'').slice(0,2048),resourceByteLength:declared===undefined?null:Number(declared)};response.destroy();request.destroy();
    }catch(cause){fail(cause);}
   });request.once('error',cause=>fail(error||cause));request.once('close',finish);signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();request.end();
  }catch(cause){clearTimeout(timer);signal?.removeEventListener('abort',abort);if(request)fail(cause);else reject(cause);}
 });
}
module.exports={readReceivedLink,validateLinkEvidence};

