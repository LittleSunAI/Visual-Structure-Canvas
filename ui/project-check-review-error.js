'use strict';
(function(){
  const captions=Object.freeze({
    PROJECT_CHECK_CANCEL_REVIEW_REQUIRED:"cancelNotApproved",
    PROJECT_CHECK_RESTORE_REVIEW_REQUIRED:"restoreNotApproved",
    EVIDENCE_DELETION_REVIEW_REQUIRED:"evidenceDeletionNotApproved",
    PROJECT_CHECK_EXPORT_REVIEW_REQUIRED:"exportNotApproved",
    GRANT_REVIEW_REQUIRED:"grantNotApproved"
  });
  const settingsCaptions=Object.freeze({
    STALE_PROJECT_CHECK_REVISION:{
      key:"checks.settings.staleRevision",
      text:"Проверка уже изменилась. Черновик сохранён; откройте форму заново."
    },
    INVALID_PROJECT_CHECK_SETTINGS_REVISION:{
      key:"checks.settings.invalidRevision",
      text:"Версия настроек проверки некорректна."
    }
  });
  function parse(error){
    const diagnostic=String(error?.message||error);
    const match=/^(?:Error invoking remote method 'project-checks:command': Error: )?\[Canvas Check:([A-Z_]+)\] (.+)$/u.exec(diagnostic);
    if(!match)return null;
    if(Object.hasOwn(settingsCaptions,match[1]))return {diagnostic,...settingsCaptions[match[1]]};
    if(!Object.hasOwn(captions,match[1]))return null;
    return {diagnostic,key:"aux.workflowCenter."+captions[match[1]],text:match[2]};
  }
  window.ProjectCheckReviewError=Object.freeze({parse});
})();
