"use strict";
const http=require('node:http'),https=require('node:https'),{invariant}=require('../multi-project/errors'),{hash}=require('./contracts'),{receiveRequest}=require('./receive-request');
const LIMITS=Object.freeze({text:1024*1024,image:32*1024*1024,audio:512*1024*1024,video:512*1024*1024});
function validateReceiveEvidence(item,value){
 const canonical=url=>receiveRequest({method:'file',items:[{url,type:item.type}]}).items[0].url,source=canonical(item.url);
 invariant(value?.schemaVersion==='ContentReceiveNetworkEvidence.v1'&&value.requestedUrl===source&&value.method==='GET'&&Number.isSafeInteger(value.status)&&value.status>=200&&value.status<300&&Number.isSafeInteger(value.byteLength)&&value.byteLength>0&&value.byteLength<=LIMITS[item.type]&&/^sha256:[a-f0-9]{64}$/u.test(value.contentHash)&&typeof value.contentType==='string'&&value.contentType.length<=2048&&typeof value.receivedAt==='string'&&Number.isFinite(Date.parse(value.receivedAt))&&value.formatValidated===false&&value.semanticReviewed===false&&Array.isArray(value.redirects)&&value.redirects.length<=5,'CONTENT_RECEIVE_RECEIPT_CHANGED','Network evidence must retain the complete bounded native GET, never a review verdict.');
 let current=source;const visited=new Set([current]);
 for(const step of value.redirects){invariant(step?.from===current&&[301,302,303,307,308].includes(step.status)&&step.to===canonical(step.to)&&!visited.has(step.to)&&!(new URL(current).protocol==='https:'&&new URL(step.to).protocol==='http:'),'CONTENT_RECEIVE_RECEIPT_CHANGED','Saved redirect provenance changed or expanded the received address.');visited.add(step.to);current=step.to;}
 invariant(value.finalUrl===current,'CONTENT_RECEIVE_RECEIPT_CHANGED','Final resource must match its exact saved redirect chain.');return value;
}
// Explicit HTTP GET of an addressed resource, without browser cookies, auth,
// filesystem paths or models. Returns actual bytes only after its socket closes.
// Publishing/registering/assigning a result is the separate native CAS boundary.
async function readReceivedResource({item,validate,signal=null,maxBytes=LIMITS[item?.type],timeoutMs=30000}){
 const source=receiveRequest({method:'file',items:[item]}).items[0];
 invariant(typeof validate==='function'&&Number.isSafeInteger(maxBytes)&&maxBytes>0&&maxBytes<=LIMITS[source.type]&&Number.isSafeInteger(timeoutMs)&&timeoutMs>0&&timeoutMs<=120000,'CONTENT_RECEIVE_BOUNDARY_REQUIRED','Network receive needs its native guard and bounded byte/time limits.');
 const check=()=>{invariant(!signal?.aborted,'OPERATION_STOPPED','Receive was stopped.');const result=validate();if(result&&typeof result.then==='function'){Promise.resolve(result).catch(()=>{});invariant(false,'CONTENT_RECEIVE_GUARD_ASYNC','Receive uses synchronous native guards at every network boundary.');}};
 const started=Date.now(),redirects=[];let current=source.url;
 for(;;){
  check();invariant(Date.now()-started<timeoutMs,'CONTENT_RECEIVE_TIMEOUT','Resource receive exceeded its bounded deadline.');
  const remaining=timeoutMs-(Date.now()-started),result=await requestBytes(current,{check,signal,maxBytes,timeoutMs:remaining});check();
  if(result.redirect){invariant(redirects.length<5,'CONTENT_RECEIVE_REDIRECT_LIMIT','Resource redirects exceeded the supported bound.');let next;try{next=new URL(result.redirect,current);}catch(_){invariant(false,'CONTENT_RECEIVE_URL_INVALID','Redirect URL is invalid.');}
   const canonical=receiveRequest({method:'file',items:[{url:next.href,type:source.type}]}).items[0].url;invariant(!redirects.some(r=>r.from===canonical)&&canonical!==current,'CONTENT_RECEIVE_REDIRECT_LOOP','Resource redirected to an already visited address.');invariant(!(new URL(current).protocol==='https:'&&new URL(canonical).protocol==='http:'),'CONTENT_RECEIVE_REDIRECT_DOWNGRADE','HTTPS resource cannot silently redirect to HTTP.');redirects.push({from:current,to:canonical,status:result.status});current=canonical;continue;
  }
  return {bytes:result.bytes,evidence:{schemaVersion:'ContentReceiveNetworkEvidence.v1',requestedUrl:source.url,finalUrl:current,method:'GET',redirects,status:result.status,contentType:result.contentType,byteLength:result.bytes.length,contentHash:hash(result.bytes),receivedAt:new Date().toISOString(),formatValidated:false,semanticReviewed:false}};
 }
}
function requestBytes(url,{check,signal,maxBytes,timeoutMs}){
 return new Promise((resolve,reject)=>{
  let result=null,error=null,request=null,response=null,total=0,ended=false;const chunks=[];
  const fail=cause=>{if(error)return;error=cause;response?.destroy();request?.destroy();};
  const aborted=()=>fail(Object.assign(new Error('Receive was stopped.'),{code:'OPERATION_STOPPED'}));
  const timer=setTimeout(()=>fail(Object.assign(new Error('Resource receive exceeded its bounded deadline.'),{code:'CONTENT_RECEIVE_TIMEOUT'})),timeoutMs);timer.unref?.();
  const finish=()=>{clearTimeout(timer);signal?.removeEventListener('abort',aborted);if(error)reject(error);else if(result)resolve(result);else reject(Object.assign(new Error('Network ended before a complete resource.'),{code:'CONTENT_RECEIVE_INCOMPLETE'}));};
  try{
   check();request=(new URL(url).protocol==='https:'?https:http).request(url,{method:'GET',agent:false,headers:{'Accept-Encoding':'identity','User-Agent':'Canvas-Content-Receive/1'}},incoming=>{
    response=incoming;try{check();const status=response.statusCode;
     if([301,302,303,307,308].includes(status)){invariant(typeof response.headers.location==='string'&&response.headers.location.length<=8192,'CONTENT_RECEIVE_URL_INVALID','Redirect needs a bounded address.');result={redirect:response.headers.location,status};response.destroy();request.destroy();return;}
     invariant(status>=200&&status<300,'CONTENT_RECEIVE_HTTP_FAILED','Resource did not return a successful HTTP response.',{status});
     const declared=response.headers['content-length'];if(declared!==undefined)invariant(/^\d+$/u.test(declared)&&Number(declared)<=maxBytes,'CONTENT_RECEIVE_TOO_LARGE','Declared resource exceeds its allowed byte bound.');
     response.on('data',chunk=>{try{check();total+=chunk.length;invariant(total<=maxBytes,'CONTENT_RECEIVE_TOO_LARGE','Actual resource exceeds its allowed byte bound.');chunks.push(Buffer.from(chunk));}catch(cause){fail(cause);}});
     response.once('error',cause=>fail(error||Object.assign(cause,{code:'CONTENT_RECEIVE_INCOMPLETE'})));
     response.once('end',()=>{try{check();invariant(total>0,'CONTENT_RECEIVE_EMPTY','An empty response is not a received material.');invariant(declared===undefined||total===Number(declared),'CONTENT_RECEIVE_INCOMPLETE','Received bytes differ from the declared complete response.');ended=true;result={bytes:Buffer.concat(chunks,total),status,contentType:String(response.headers['content-type']||'').slice(0,2048)};request.destroy();}catch(cause){fail(cause);}});
     response.once('close',()=>{if(!ended&&!result&&!error)fail(Object.assign(new Error('Response closed before complete bytes.'),{code:'CONTENT_RECEIVE_INCOMPLETE'}));});
    }catch(cause){fail(cause);}
   });
   request.once('error',cause=>fail(error||cause));request.once('close',finish);signal?.addEventListener('abort',aborted,{once:true});if(signal?.aborted)aborted();request.end();
  }catch(cause){clearTimeout(timer);signal?.removeEventListener('abort',aborted);if(request){fail(cause);}else reject(cause);}
 });
}
module.exports={readReceivedResource,LIMITS,validateReceiveEvidence};
