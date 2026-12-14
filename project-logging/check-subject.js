'use strict';
const {sha}=require('./scanner'),{capturedLoggingInput,places}=require('./model-contract');
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b),positive=v=>['PASS','PASSED','COMPLETE','COMPLETED'].includes(String(v||'').toUpperCase());

// Presentation of accepted native results. Never re-decode an unaccepted raw
// answer, repair a receipt, run verification, or claim current worktree proof.
function projectLoggingCheck(state,role){
 if(!['loggingPlanReviewer','loggingVerifier'].includes(role))return null;
 const record=role==='loggingPlanReviewer'?state.review:state.verification;if(!record)return null;
 const turn=state.modelTurns?.[role],input=turn?capturedLoggingInput({...turn,role},{inventory:state.inventory,instructionSet:state.instructionSet}):null,output=turn?.output;
 let bound=!!(input&&turn.status==='completed'&&turn.attemptId&&turn.threadId&&turn.turnId&&output&&record.summary===output.summary),matches=false,recordedVerdict=record.verdict??null;
 if(bound&&role==='loggingPlanReviewer'){
  if(!Array.isArray(output.rejected)||!Array.isArray(input.plan?.candidates))bound=false;
  else{const predicted=JSON.parse(JSON.stringify(input.plan)),rows=places(role,input),seen=new Set();for(const issue of output.rejected){const addressed=typeof issue?.pointId==='string'||typeof issue?.path==='string'&&typeof issue?.name==='string'&&Number.isSafeInteger(issue?.line),targets=addressed?rows.filter(row=>(issue.pointId===undefined||row.pointId===issue.pointId)&&['path','name','line'].every(key=>issue[key]===undefined||row[key]===issue[key])):[],target=targets[0],key=target&&JSON.stringify([target.pointId,target.path,target.name,target.line]);if(targets.length!==1||typeof issue.reason!=='string'||!issue.reason.trim()||seen.has(key)){bound=false;break;}seen.add(key);const candidate=predicted.candidates.find(row=>same(row,target));if(!candidate){bound=false;break;}candidate.status='REJECTED';candidate.reason=issue.reason;}
   if(bound){recordedVerdict=output.rejected.length?'REJECT':'PASS';matches=same(input.settings,state.settings)&&same(predicted,state.plan);}}
 }else if(bound){bound=record.verdict===output.verdict&&same(record.findings,output.findings);matches=bound&&same(input.settings,state.settings)&&same(input.plan,state.plan)&&same(input.receipt,state.receipt);}
 const contradictory=positive(recordedVerdict)&&((Object.hasOwn(record,'findings')&&(!Array.isArray(record.findings)||record.findings.length>0))||(Object.hasOwn(record,'issues')&&(!Array.isArray(record.issues)||record.issues.length>0)));
 const verdict=contradictory?'EVIDENCE_GAP':bound?(matches?recordedVerdict:'stale'):positive(recordedVerdict)||!recordedVerdict?'unverified':recordedVerdict;
 return {...record,verdict,recordedVerdict,subjectBound:bound,subject:{kind:role==='loggingPlanReviewer'?'captured-logging-plan':'captured-logging-installation',operationId:state.operationId,attemptId:turn?.attemptId??null,threadId:turn?.threadId??null,turnId:turn?.turnId??null,inputHash:turn?.inputHash??null,hash:bound?sha(JSON.stringify(role==='loggingPlanReviewer'?input.plan:input.receipt)):null,matchesSavedRecord:matches},currentFilesVerified:false};
}
module.exports={projectLoggingCheck};
