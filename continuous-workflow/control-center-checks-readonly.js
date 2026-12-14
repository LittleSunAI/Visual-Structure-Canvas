'use strict';
const {invariant}=require('../multi-project/errors');
const {savedRevision,savedPage}=require('../multi-project/control-center-read-utils');

const CHECK_ROLES=new Set(['final-auditor','step-verifier','repair-verifier']);
const present=value=>value!==undefined&&value!==null;
const version=value=>Number.isSafeInteger(value)&&value>=0;
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const fact=(status,path,reason)=>({status,path,...(reason?{reason}:{})});
const recorded=(value,path,applicable=true)=>fact(!applicable?'not-applicable':present(value)?'recorded':'unknown',path,!applicable?'not-yet-required':present(value)?undefined:'not-recorded');
const partial=value=>['unknown','conflict','ambiguous'].includes(value.status);

// Display only: this module consumes one bounded, owner-validated snapshot.
// It never reconstructs a flow, accepts a result, or fingerprints live source.
function projectNativeChecks({snapshot,projectId,taskId,runId,target,verificationPlan,planApplicability,verificationPlanApplicability}){
 const {task,state}=snapshot,flow=state?.lightweightFlow,list=target.list===undefined?'audits':target.list;
 invariant(['audits','defects','fixCycles','attempts'].includes(list),'TARGET_MISMATCH','Unknown native checks list.');
 const coverage=[],note=value=>{coverage.push(value);return value;};
 const arrays={};
 for(const name of ['audits','defects','fixCycles']){
  arrays[name]=Array.isArray(flow?.[name])?flow[name]:[];
  note(recorded(Array.isArray(flow?.[name])?flow[name]:null,`state.lightweightFlow.${name}`));
 }
 const audits=arrays.audits,defects=arrays.defects,cycles=arrays.fixCycles;
 const completed=Array.isArray(state?.completedParts)?state.completedParts:[];
 const isCheck=part=>CHECK_ROLES.has(part?.role)||CHECK_ROLES.has(part?.operationKind)||[...CHECK_ROLES].some(role=>part?.contractId===`LW:${role}`);
 const inputs=completed.flatMap((part,index)=>isCheck(part)?[{part,source:'saved-completed-part',path:`state.completedParts[${index}]`}]:[]);
 if(isCheck(state?.partSnapshot))inputs.push({part:state.partSnapshot,source:'active-part-snapshot',path:'state.partSnapshot'});
 const keys=inputs.map(({part})=>JSON.stringify([runId,part.contractId??null,part.generation??null,part.threadId??null,part.turnId??null,part.contextKey??null]));
 const keyCounts=new Map();for(const key of keys)keyCounts.set(key,(keyCounts.get(key)??0)+1);
 const attempts=inputs.map(({part,source,path},index)=>{
  const final=part.contractId==='LW:final-auditor',expectedRole=part.contractId?.startsWith('LW:')?part.contractId.slice(3):null;
  let binding=fact('unknown',path,'not-recorded'),auditId=null,candidateVersion=null;
  const match=typeof part.contextKey==='string'?/^light:final-auditor:(.+):candidate-(0|[1-9][0-9]*)$/u.exec(part.contextKey):null;
  const foreign=present(part.projectId)&&part.projectId!==projectId||present(part.taskId)&&part.taskId!==taskId||present(part.runId)&&part.runId!==runId;
  if(foreign||present(part.role)&&present(expectedRole)&&part.role!==expectedRole)binding=fact('conflict',path,'contradictory-owner-or-role');
  else if(keyCounts.get(keys[index])>1)binding=fact('ambiguous',path,'duplicate-native-attempt-key');
  else if(final&&match&&version(Number(match[2]))){
   candidateVersion=Number(match[2]);
   const matches=audits.filter(audit=>audit.auditId===match[1]);
   if(part.partId!==match[1]||present(part.candidateVersion)&&part.candidateVersion!==candidateVersion)binding=fact('conflict',path,'contradictory-audit-or-candidate');
   else if(matches.length>1)binding=fact('ambiguous',path,'duplicate-audit-id');
   else if(part.role==='final-auditor'&&matches.length===1&&version(part.generation)&&part.generation>0&&part.threadId&&part.turnId){binding=fact('recorded',path);auditId=match[1];}
  }else if(final&&present(part.contextKey))binding=fact('conflict',`${path}.contextKey`,'invalid-writer-context-key');
  else if(!final&&CHECK_ROLES.has(expectedRole)&&part.role===expectedRole)binding=fact('not-applicable',path,'step-or-repair-scope');
  if(binding.status==='recorded'&&Array.isArray(part.nativeTurnReceipts)&&part.nativeTurnReceipts.length){
   if(part.nativeTurnReceipts.some(receipt=>receipt.threadId!==part.threadId)||!part.nativeTurnReceipts.some(receipt=>receipt.threadId===part.threadId&&receipt.turnId===part.turnId)){binding=fact('conflict',`${path}.nativeTurnReceipts`,'contradictory-native-turn-refs');auditId=null;}
  }
  note(binding);
  const history=(task.settingsHistory??[]).filter(item=>Number.isSafeInteger(part.settingsRevision)&&part.settingsRevision>0&&item.revision===part.settingsRevision&&item.settings&&typeof item.settings==='object');
  const settings=history.length>1?fact('ambiguous',`${path}.settingsRevision`,'duplicate-settings-revision'):history.length===1?fact('recorded',`${path}.settingsRevision`):recorded(part.settings,`${path}.settings`);
  note(settings);
  const hasActual=part.actualModelProfile?.modelId&&part.actualModelProfile?.reasoningEffort;
  const receipts=Array.isArray(part.nativeTurnReceipts)?part.nativeTurnReceipts:[];
  const receiptCoverage=receipts.map((receipt,i)=>({identity:note(recorded(receipt.threadId&&receipt.turnId?receipt:null,`${path}.nativeTurnReceipts[${i}]`)),actualModel:note(recorded(receipt.modelId&&receipt.reasoningEffort?receipt:null,`${path}.nativeTurnReceipts[${i}]`))}));
  const actualModel=note(recorded(hasActual?part.actualModelProfile:null,`${path}.actualModelProfile`,source==='saved-completed-part'));
  const evidence=note(recorded(part.evidence,`${path}.evidence`,source==='saved-completed-part'));
  const nativeTurns=note(recorded(Array.isArray(part.nativeTurnReceipts)&&receipts.length?receipts:null,`${path}.nativeTurnReceipts`,source==='saved-completed-part'));
  const candidateRoot=note(recorded(auditId?part.candidateRootHash:null,`${path}.candidateRootHash`,final&&source==='saved-completed-part'));
  const candidateConsistency=auditId&&candidateVersion===flow?.candidateVersion&&present(part.candidateRootHash)&&present(flow.candidateRootHash)&&part.candidateRootHash!==flow.candidateRootHash?note(fact('conflict',`${path}.candidateRootHash`,'same-version-root-conflict')):null;
  const pending=state?.pendingTransition;
  const transition=pending&&present(part.generation)&&present(part.turnId)&&pending.generation===part.generation&&pending.turnId===part.turnId?{status:pending.status??'unknown',path:'state.pendingTransition',outcomeAccepted:false}:{status:'not-pending',outcomeAccepted:'not-inferred'};
  return {...part,source,sourcePath:path,key:keys[index],rowReference:path,binding:{...binding,auditId,candidateVersion},
   candidate:{version:candidateVersion,rootHash:candidateRoot.status==='recorded'?part.candidateRootHash:null},
   actualModel:hasActual?{status:'recorded',profile:part.actualModelProfile}:{status:'unknown',profile:null},
   ...(history.length===1?{settingsReference:`settings-revision:${part.settingsRevision}`,settingsSource:'immutable-task-settings-history'}:present(part.settings)?{settingsSource:'part-snapshot'}:{}),
   transition,fieldCoverage:{binding,settings,actualModel,evidence,nativeTurns,candidateRoot,candidateConsistency,receipts:receiptCoverage}};
 });
 const relation=row=>{
  if(version(row.candidateVersion)&&version(flow?.candidateVersion)){
   if(row.candidateVersion!==flow.candidateVersion)return 'historical-candidate';
   if(present(row.candidateRootHash)&&present(flow.candidateRootHash)&&row.candidateRootHash!==flow.candidateRootHash)return 'unknown';
   if(present(row.candidateSnapshotRef)&&present(state?.candidateSnapshotRef)&&!same(row.candidateSnapshotRef,state.candidateSnapshotRef))return 'unknown';
   return 'recorded-current-candidate';
  }
  if(present(row.candidateSnapshotRef)&&present(state?.candidateSnapshotRef))return same(row.candidateSnapshotRef,state.candidateSnapshotRef)?'recorded-current-candidate':'historical-candidate';
  return 'unknown';
 };
 const auditRows=audits.map((audit,index)=>{
  const path=`state.lightweightFlow.audits[${index}]`,hasOutcome=['pass','revise','stale'].includes(audit.status);
  const linked=attempts.filter(attempt=>attempt.binding.auditId===audit.auditId&&attempt.binding.status==='recorded');
  const outcomeAttempts=linked.filter(attempt=>attempt.binding.candidateVersion===audit.candidateVersion&&attempt.transition.status==='not-pending');
  const binding=note(hasOutcome&&!outcomeAttempts.length?fact('unknown',path,'accepted-attempt-not-recorded'):fact(hasOutcome?'recorded':'not-applicable',path,hasOutcome?undefined:'not-yet-required'));
  const candidate=note(recorded(version(audit.candidateVersion)?audit.candidateVersion:null,`${path}.candidateVersion`,hasOutcome));
  const subjectRelation=relation(audit);
  if(hasOutcome&&subjectRelation==='unknown')note(fact('conflict',path,'candidate-relation-unknown'));
  return {...audit,rawStatus:audit.status??null,subjectRelation,sourcePath:path,
   attemptRefs:linked.map(attempt=>({key:attempt.key,sourcePath:attempt.sourcePath,candidateVersion:attempt.binding.candidateVersion,transition:attempt.transition})),
   defectRefs:defects.filter(defect=>defect.origin?.kind==='audit'&&defect.origin.value===audit.auditId).map(defect=>defect.defectId),
   fixCycleRefs:cycles.filter(cycle=>cycle.auditId===audit.auditId).map(cycle=>cycle.fixCycleId),fieldCoverage:{attemptBinding:binding,candidate}};
 });
 const defectRows=defects.map(defect=>({...defect,auditRef:defect.origin?.kind==='audit'?defect.origin.value??null:null,fixCycleRefs:cycles.filter(cycle=>cycle.fixCycleId===defect.fixCycleId||Array.isArray(cycle.defectIds)&&cycle.defectIds.includes(defect.defectId)).map(cycle=>cycle.fixCycleId)}));
 const flowChecks=Array.isArray(flow?.verificationChecks)?flow.verificationChecks:null,documentChecks=Array.isArray(verificationPlan?.checks)?verificationPlan.checks:null;
 // Mirror only the saved visual applicability filter, without constructing
 // audits or guessing check IDs. Keep the entire original document reachable.
 const selected=documentChecks?.filter(check=>flow?.visualVerificationMode!=='off'||check.requires_visual_evidence!==true);
 const auditChecks=audits.flatMap(audit=>audit.kind==='verification-whole'&&Array.isArray(audit.checks)?audit.checks:audit.kind==='verification-item'&&audit.check?[audit.check]:[]);
 const checklistRequired=verificationPlanApplicability.required;
 const checklistBinding=checklistRequired===false?fact('not-applicable','state.lightweightFlow.verificationChecks','frozen-disabled'):
  planApplicability.mode==='conflict'?fact('conflict','state.planBinding','frozen-applicability-conflict'):
  !flowChecks||!documentChecks?fact('unknown','state.lightweightFlow.verificationChecks','not-recorded'):
  !same(flowChecks,selected)||!same(flowChecks,auditChecks)?fact('conflict','state.lightweightFlow.verificationChecks','checklist-flow-mismatch'):
  flow?.plan?.status!=='accepted'?fact('unknown','state.lightweightFlow.plan.status','acceptance-not-confirmed'):
  present(flow?.plan?.acceptedRevision)&&present(state?.planRevision)&&flow.plan.acceptedRevision!==state.planRevision?fact('conflict','state.lightweightFlow.plan.acceptedRevision','accepted-plan-revision-conflict'):
  fact('recorded','state.lightweightFlow.verificationChecks');
 note(checklistBinding);
 const lightweightSubject=flow?.owner==='lightweight-dispatcher'&&flow.version===1&&version(flow.candidateVersion)&&!state?.executionLedger;
 const candidateRefs={snapshot:!present(state?.candidateSnapshotRef)&&lightweightSubject?fact('not-applicable','state.candidateSnapshotRef','native-lightweight-version-root-subject'):recorded(state?.candidateSnapshotRef,'state.candidateSnapshotRef',present(state?.candidateSnapshotRef)||audits.some(audit=>['pass','revise','stale'].includes(audit.status))),version:recorded(flow?.candidateVersion,'state.lightweightFlow.candidateVersion',!!flow),rootHash:recorded(flow?.candidateRootHash,'state.lightweightFlow.candidateRootHash',audits.some(audit=>['pass','revise','stale'].includes(audit.status)))};
 Object.values(candidateRefs).forEach(note);
 const historyCoverage=note(recorded(Array.isArray(state?.completedParts)?state.completedParts:null,'state.completedParts'));
 const resultHistoryKnown=!!flow&&['audits','defects','fixCycles'].every(name=>Array.isArray(flow[name]))&&historyCoverage.status==='recorded'&&auditRows.every(row=>!['pass','revise','stale'].includes(row.rawStatus)||row.fieldCoverage.attemptBinding.status==='recorded')&&attempts.every(row=>!partial(row.binding));
 if(planApplicability.required===null)note(fact(planApplicability.mode==='conflict'?'conflict':'unknown','state.planBinding','frozen-applicability-unknown'));
 if(checklistRequired===null)note(fact('unknown','state.lightweightFlow.useVerificationPlan','frozen-applicability-unknown'));
 const rows={audits:auditRows,defects:defectRows,fixCycles:cycles.map(cycle=>({...cycle})),attempts:attempts.map(row=>({...row,subjectRelation:row.binding.status==='recorded'?relation({candidateVersion:row.binding.candidateVersion,candidateRootHash:row.candidate.rootHash,candidateSnapshotRef:row.candidateSnapshotRef}):'unknown'}))};
 const counts=Object.fromEntries(Object.entries(rows).map(([name,items])=>{const statuses=new Map();for(const item of items){const key=item.status??'unknown';statuses.set(key,(statuses.get(key)??0)+1);}return [name,{total:items.length,statuses:Object.fromEntries(statuses)}];}));
 const revision=savedRevision([projectId,taskId,runId,'checks',list,snapshot,verificationPlan]);
 const fieldCoverage={checklist:checklistBinding,candidateRefs,attemptBinding:attempts.map(row=>row.fieldCoverage.binding),settings:attempts.map(row=>row.fieldCoverage.settings),actualModel:attempts.map(row=>row.fieldCoverage.actualModel),evidence:attempts.map(row=>row.fieldCoverage.evidence),history:{...historyCoverage,complete:resultHistoryKnown,scope:'retained-run-snapshot',serverHistoryKnown:false},complete:!coverage.some(partial),issues:coverage.filter(partial)};
 return {source:flow?'saved-native-managed-run':'legacy-compact',applicability:{plan:planApplicability,verificationPlan:verificationPlanApplicability},
  subject:{projectId,taskId,runId,runRevision:state?.revision??null,planBinding:state?.planBinding??null,planRevision:state?.planRevision??null,candidateSnapshotRef:state?.candidateSnapshotRef??null,candidateVersion:flow?.candidateVersion??null,candidateRootHash:flow?.candidateRootHash??null},
  current:{operation:flow?.current??null,taskState:flow?.taskState??null,failure:flow?.failure??null,error:state?.error??null,activePart:state?.activePart??null,partSnapshot:state?.partSnapshot??null},
  checklist:{flowChecks,documentReference:verificationPlan===null?null:'verificationPlan',planStatus:flow?.plan?.status??null,acceptedRevision:flow?.plan?.acceptedRevision??null,acceptanceConfirmed:checklistBinding.status==='recorded',flowBinding:checklistBinding},
  counts,page:{list,...savedPage(rows[list],{...target,list},revision)},fieldCoverage,currentSourceVerified:false};
}
module.exports={projectNativeChecks};
