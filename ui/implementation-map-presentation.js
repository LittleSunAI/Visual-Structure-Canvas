(function(root){
 'use strict';
 const stages=new Set(['starting','snapshot-ready','outline-review','outline-ready','targets-ready','chapter-review','chapters-ready','technical-review','editorial-review','document-ready','complete']);
 function role(role,t){if(role==='outline-author')return t('role.outlineAuthor');if(role==='outline-reviewer')return t('role.outlineReviewer');if(role==='identity-matcher')return t('role.matcher');if(role.startsWith('capsule-author-'))return t('capsuleAuthor');if(role.startsWith('chapter-reviewer-'))return t('role.chapterReviewer');if(role.startsWith('technical-auditor-'))return t('role.technicalAuditor');if(role.startsWith('editorial-auditor-'))return t('role.editorialAuditor');return role;}
 function stage(session,t){return [t(stages.has(session.stage)?'stage.'+session.stage:'codeWork'),session.progress?.role?role(session.progress.role,t):'',session.progress?.key||'',session.progress?.total!==undefined?`${session.progress.completed||0}/${session.progress.total}`:'',session.progress?.attempt?t('attempt',{count:session.progress.attempt}):''].filter(Boolean).join(' · ');}
 function failure(error,t){return error==='MAP_AUTHORING_INSTRUCTION_CHANGED'?t('savedInstructionsUnavailable'):t('failure',{error:error||'INTERNAL'});}
 function left({authored,attempt,result,state,graph},t,formatDate){
  if(authored){const s=authored.status;
   if(s==='RUNNING')return t('runningStage',{stage:stage(authored,t)});
   if(s==='WAITING')return t(authored.error==='usage_limit_exceeded'?'waitAccount':'waitConnection');
   if(s==='PAUSED')return t('paused');if(s==='STOPPED')return t('stopped');if(s==='RECOVERY_REQUIRED')return t('recoveryPrevious');
   if(s==='FAILED')return failure(authored.error,t);if(s==='CANCELLED')return t('cancelled');
   if(s==='SUCCEEDED')return t(state.effectiveMapStatus?.status==='NOT_CONFIRMED'?'unconfirmed':authored.command==='selected-update'?'selectedUpdated':authored.command==='add-missing'?'missingChecked':'mapUpdated');
  }
  const native={RUNNING:'running',RECOVERY_REQUIRED:'recovery',FAILED:'error',CANCELLED:'cancelled'}[attempt?.runStatus];if(native)return t(native);
  const resultKey={CURRENT_WITH_ATTENTION:'attention',MISSING_CHECKED_NOT_FULLY_VERIFIED:'missingUnconfirmed',NOT_CONFIRMED:'unconfirmed'}[result?.status];if(resultKey)return t(resultKey);
  if(result?.status==='CURRENT')return t('checkedAt',{date:formatDate(result.checkedAt)});
  return t(graph.lifecycle==='absent'?'neverUpdated':'unconfirmed');
 }
 function summary(authored,state,t){
  if(authored.status==='SUCCEEDED')return t(state.effectiveMapStatus?.status==='NOT_CONFIRMED'?'unconfirmed':authored.command==='selected-update'?'selectedUpdated':authored.command==='add-missing'?'missingChecked':'mapUpdated');
  if(authored.status==='WAITING')return t(authored.error==='usage_limit_exceeded'?'waitAccount':'waitConnection');
  if(authored.status==='FAILED')return failure(authored.error,t);
  return t({RUNNING:'running',PAUSED:'paused',STOPPED:'stopped',RECOVERY_REQUIRED:'recoveryRequired'}[authored.status]||'unknownState');
 }
 function legacySummary({attempt,effective,state},t,formatDate){
  const status={RUNNING:'running',RECOVERY_REQUIRED:'recovery',CANCELLED:'cancelled'}[attempt?.runStatus];if(status)return t(status);
  if(attempt?.error)return t('lastFailed');if(effective)return t('statusDate',{status:t('status.'+(['CURRENT','CURRENT_WITH_ATTENTION','MISSING_CHECKED_NOT_FULLY_VERIFIED','NOT_CONFIRMED'].includes(effective.status)?effective.status:'NOT_CONFIRMED')),date:formatDate(effective.checkedAt)});
  return t(state.lifecycle==='absent'?'neverUpdated':'unconfirmed');
 }
 const api={role,stage,left,summary,legacySummary};if(typeof module==='object'&&module.exports)module.exports=api;if(root)root.ImplementationMapPresentation=Object.freeze(api);
})(typeof window==='object'?window:null);
