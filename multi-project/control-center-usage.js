'use strict';
const fields=['inputTokens','outputTokens','cachedInputTokens','cacheWriteInputTokens','reasoningOutputTokens','totalTokens'];
const key=ref=>JSON.stringify([ref.projectId,ref.threadId,ref.turnId]);
const identity=ref=>ref&&['projectId','threadId','turnId'].every(name=>typeof ref[name]==='string'&&ref[name]);
const amount=value=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0?value:null;

// Count last per exact native turn; cumulative thread total is never a turn.
// The caller supplies already-authorized ownership, not guessed title matches.
function aggregateNativeTurnUsage({expectedTurns,samples,sourceComplete=false}={}){
 const expected=new Map(),selected=new Map(),issues=[];
 for(const ref of expectedTurns||[]){if(identity(ref))expected.set(key(ref),ref);else issues.push({code:'USAGE_IDENTITY_INVALID'});}
 for(const sample of samples||[]){if(!identity(sample)||!expected.has(key(sample)))continue;
  const usage=sample.usage?.last??(!sample.usage?.total?sample.usage:null);if(!usage||typeof usage!=='object')continue;
  const values=Object.fromEntries(fields.map(field=>[field,amount(usage[field])])),stamp=Date.parse(sample.usageObservedAt||sample.updatedAt||sample.recordedAt||sample.completedAt||'');
  if(values.totalTokens===null&&values.inputTokens!==null&&values.outputTokens!==null&&Number.isSafeInteger(values.inputTokens+values.outputTokens))values.totalTokens=values.inputTokens+values.outputTokens;
  if(values.cachedInputTokens!==null&&values.inputTokens!==null&&values.cachedInputTokens>values.inputTokens){values.cachedInputTokens=null;issues.push({code:'USAGE_CACHE_INVALID',threadId:sample.threadId,turnId:sample.turnId});}
  if(values.reasoningOutputTokens!==null&&values.outputTokens!==null&&values.reasoningOutputTokens>values.outputTokens){values.reasoningOutputTokens=null;issues.push({code:'USAGE_REASONING_INVALID',threadId:sample.threadId,turnId:sample.turnId});}
  if(fields.every(field=>values[field]===null))continue;
  const candidate={...expected.get(key(sample)),values,sampleAt:Number.isFinite(stamp)?stamp:null,source:sample.source||null},prior=selected.get(key(sample));
  if(!prior){selected.set(key(sample),candidate);continue;}
  if(JSON.stringify(prior.values)===JSON.stringify(values))continue;
  if(prior.sampleAt!==null&&candidate.sampleAt!==null&&prior.sampleAt!==candidate.sampleAt){if(candidate.sampleAt>prior.sampleAt)selected.set(key(sample),candidate);continue;}
  selected.set(key(sample),{...candidate,values:Object.fromEntries(fields.map(field=>[field,null])),ambiguous:true});issues.push({code:'USAGE_SAMPLE_CONFLICT',threadId:sample.threadId,turnId:sample.turnId});
 }
 const known={},totals={},fieldCoverage={};
 for(const field of fields){let sum=0,count=0;for(const sample of selected.values())if(sample.values[field]!==null){sum+=sample.values[field];count++;}const valid=Number.isSafeInteger(sum);if(!valid)issues.push({code:'USAGE_SUM_UNAVAILABLE',field});known[field]=valid&&count>0?sum:null;fieldCoverage[field]={knownTurns:count,expectedTurns:expected.size};totals[field]=valid&&sourceComplete&&expected.size>0&&count===expected.size?sum:null;}
 return {totals,known,fieldCoverage,coverage:{complete:sourceComplete&&expected.size>0&&selected.size===expected.size&&!issues.length&&['inputTokens','outputTokens','totalTokens'].every(field=>fieldCoverage[field].knownTurns===expected.size),sourceComplete,expectedTurns:expected.size,recordedTurns:selected.size,missingTurns:expected.size-selected.size,issues},turns:[...selected.values()]};
}
module.exports={aggregateNativeTurnUsage};
