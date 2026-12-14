'use strict';
// Optional public display references. Never an execution receipt or an access grant.
const validId=value=>typeof value==='string'&&value.length>=1&&value.length<=250&&!/[\r\n\0]/u.test(value);
const sources=new Set(['stream-notification','native-history-parent','native-invocation-start','validation']);
const provenances=new Set(['explicit-event-turn','previous-explicit-item','native-parent','captured-start','unconfirmed-event','invalid']);
const reasons=new Set(['no-active-invocation','conflicting-native-identities','event-turn-not-recorded','native-item-not-recorded','parent-turn-not-recorded','invalid-native-metadata','native-owner-conflict','parent-thread-not-recorded']);
const provenanceBySource={
 'stream-notification':new Set(['explicit-event-turn','previous-explicit-item','native-parent','unconfirmed-event']),
 'native-history-parent':new Set(['native-parent']),
 'native-invocation-start':new Set(['captured-start']),
 'validation':new Set(['invalid'])
};
const states=new Set(['exact-turn-item','exact-turn-item-missing','unbound']);
const idKeys=['threadId','turnId','itemId'];
const ownerKeys=['projectId','taskId','runId','nativeRole'];
function make({threadId,turnId,itemId,source,provenance,reason,eventThreadId,eventTurnId,...owner}){
 const result={};
 for(const key of idKeys)if(validId({threadId,turnId,itemId}[key]))result[key]={threadId,turnId,itemId}[key];
 const exact=!!(result.threadId&&result.turnId);
 if(!exact){delete result.turnId;delete result.itemId;}
 result.nativeBinding={source,provenance,state:exact?(result.itemId?'exact-turn-item':'exact-turn-item-missing'):'unbound'};
 if(reason)result.nativeBinding.reason=reason;
 for(const [key,value] of Object.entries({eventThreadId,eventTurnId}))if(validId(value))result.nativeBinding[key]=value;
 for(const key of ownerKeys)if(validId(owner[key]))result.nativeBinding[key]=owner[key];
 return result;
}
const invalid=(reason='invalid-native-metadata')=>({nativeBinding:{source:'validation',provenance:'invalid',state:'unbound',reason}});
function normalize(message,expected={}){
 if(!message||typeof message!=='object')return {};
 const binding=message.nativeBinding,hasBinding=binding!==undefined&&binding!==null;
 const result={};
 for(const key of [...idKeys,...ownerKeys]){
  if(message[key]===undefined||message[key]===null)continue;
  if(!validId(message[key]))return invalid();
  if(expected[key]!==undefined&&message[key]!==expected[key])return invalid('native-owner-conflict');
  result[key]=message[key];
 }
 if(!['user','assistant',undefined].includes(message.role)&&Object.keys(result).length)return invalid();
 if(!hasBinding)return result; // Saved legacy scalar refs are not relabeled by inference.
 if(!['user','assistant',undefined].includes(message.role))return invalid();
 if(typeof binding!=='object'||Array.isArray(binding)||!sources.has(binding.source)||!provenances.has(binding.provenance)||!states.has(binding.state)||!provenanceBySource[binding.source].has(binding.provenance))return invalid();
 if(binding.source==='validation'&&binding.state!=='unbound'||binding.provenance==='unconfirmed-event'&&binding.state!=='unbound'||binding.provenance==='previous-explicit-item'&&binding.state!=='exact-turn-item'||binding.source==='native-invocation-start'&&binding.state!=='exact-turn-item-missing')return invalid();
 const clean={source:binding.source,provenance:binding.provenance,state:binding.state};
 for(const [key,ref] of [['eventThreadId','threadId'],['eventTurnId','turnId']]){
  if(binding[key]===undefined)continue;
  if(!validId(binding[key])||result[ref]!==undefined&&binding[key]!==result[ref])return invalid();
  clean[key]=binding[key];
 }
 if(binding.reason!==undefined){if(!reasons.has(binding.reason))return invalid();clean.reason=binding.reason;}
 for(const key of ownerKeys){
  if(binding[key]===undefined||binding[key]===null)continue;
  if(!validId(binding[key]))return invalid();
  if(expected[key]!==undefined&&binding[key]!==expected[key]||result[key]!==undefined&&result[key]!==binding[key])return invalid('native-owner-conflict');
  clean[key]=binding[key];
 }
 if(binding.state==='exact-turn-item'&&!(result.threadId&&result.turnId&&result.itemId)||binding.state==='exact-turn-item-missing'&&!(result.threadId&&result.turnId&&!result.itemId)||binding.state==='unbound'&&(result.turnId||result.itemId))return invalid();
 result.nativeBinding=clean;
 return result;
}
function sanitize(message,expected={}){
 const result={...message};
 for(const key of [...idKeys,...ownerKeys,'nativeBinding'])delete result[key];
 return {...result,...normalize(message,expected)};
}
function merge(previous,next,expected={}){
 const clean=normalize(next,expected),old=normalize(previous,expected);
 // An uncertain/conflicting repeat must never replace a proven reference.
 if(old.turnId&&(clean.turnId!==old.turnId||clean.threadId!==old.threadId||old.itemId&&clean.itemId!==old.itemId))return old;
 return clean;
}
module.exports={validId,make,normalize,sanitize,merge};
