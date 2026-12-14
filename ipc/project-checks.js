"use strict";
const {SOURCE_REVIEW_FINGERPRINT}=require("../project-checks/source-review-guard");
function reviewRequired(code,message){
  // Electron forwards the message of a thrown IPC error. Keep the code
  // available for presentation without changing the command or its receipt.
  return Object.assign(new Error(`[Canvas Check:${code}] ${message}`),{code});
}
const SETTINGS_PRESENTATION_CODES=new Set([
  "STALE_PROJECT_CHECK_REVISION","INVALID_PROJECT_CHECK_SETTINGS_REVISION"
]);

function registerProjectChecksIpc({ipcMain, controlPlane, confirmGrant = null, confirmCancel = null, confirmRestore = null, confirmEvidenceDeletion = null,confirmExport = null,beforeOperation = null,withSourceReview=null}) {
  const handle = (channel, operation,{observe=false}={}) => {const listener=async (_event, payload = {}) => {if(beforeOperation&&!observe)await beforeOperation();return operation(payload && typeof payload === "object" ? payload : {});};if(channel==="project-checks:command"){if(withSourceReview)listener.nativeSourceReviewAdmission=true;if(typeof controlPlane.replayCompletedCommandReadonly==='function')listener.nativeCommandReplay=({args,request})=>controlPlane.replayCompletedCommandReadonly(args[0],request);}ipcMain.handle(channel,listener);};
  handle("project-checks:overview", () => controlPlane.overview());
  handle('project-checks:execution-context',()=>controlPlane.executionContextReadonly(),{observe:true});
  handle('project-checks:execution-command',request=>controlPlane.controlExecution(request),{observe:true});
  handle("project-checks:session", payload => controlPlane.session(payload.sessionId));
  handle("project-checks:create", payload => controlPlane.create(payload));
  for(const operation of ["conversations","conversation","journal-page","journal-file"])handle(`project-checks:${operation}`,payload=>controlPlane.observe(operation,payload),{observe:true});
  handle("project-checks:command", async payload => {
    const type=String(payload.type||"");
    if(type==="update-check-settings"){
      try{return await controlPlane.command(payload);}
      catch(error){
        if(!SETTINGS_PRESENTATION_CODES.has(error?.code))throw error;
        throw Object.assign(reviewRequired(error.code,error.message),{cause:error,currentRevision:error.currentRevision});
      }
    }
    if(withSourceReview&&["restore-baseline","cancel-session"].includes(type))return withSourceReview(payload,async secured=>{
      if(secured.confirmed!==true)return controlPlane.command(secured);
      const preview=await controlPlane.command({...secured,confirmed:false}),approved=type==="cancel-session"?await confirmCancel?.({...secured,cancelPreview:preview.cancelPreview}):await confirmRestore?.({...secured,restorePreview:preview.restorePreview});
      if(!approved)throw type==="cancel-session"
        ? reviewRequired("PROJECT_CHECK_CANCEL_REVIEW_REQUIRED","Session cancellation was not approved.")
        : reviewRequired("PROJECT_CHECK_RESTORE_REVIEW_REQUIRED","Baseline restoration was not approved.");
      const displayed=type==="cancel-session"?preview.cancelPreview:preview.restorePreview;
      return controlPlane.command({...secured,[SOURCE_REVIEW_FINGERPRINT]:displayed?.currentTreeFingerprint||null});
    });
    if(type==="cancel-session"&&payload.confirmed===true){
      const preview=await controlPlane.command({...payload,confirmed:false});
      const approved=confirmCancel?await confirmCancel({...payload,cancelPreview:preview.cancelPreview}):false;
      if(!approved)throw reviewRequired("PROJECT_CHECK_CANCEL_REVIEW_REQUIRED","Session cancellation was not approved.");
      return controlPlane.command(payload);
    }
    if(type==="restore-baseline"&&payload.confirmed===true){
      const preview=await controlPlane.command({...payload,confirmed:false});
      const approved=confirmRestore?await confirmRestore({...payload,restorePreview:preview.restorePreview}):false;
      if(!approved)throw reviewRequired("PROJECT_CHECK_RESTORE_REVIEW_REQUIRED","Baseline restoration was not approved.");
      return controlPlane.command(payload);
    }
    if(type==="delete-evidence-now"){
      const approved=confirmEvidenceDeletion?await confirmEvidenceDeletion(payload):false;
      if(!approved)throw reviewRequired("EVIDENCE_DELETION_REVIEW_REQUIRED","Early evidence deletion was not approved.");
      return controlPlane.command(payload);
    }
    if(type==="export-report"){
      const approved=confirmExport?await confirmExport(payload):false;
      if(!approved)throw reviewRequired("PROJECT_CHECK_EXPORT_REVIEW_REQUIRED","Report export was not approved.");
      return controlPlane.command(payload);
    }
    if (type !== "grant") return controlPlane.command(payload);
    const approved = confirmGrant ? await confirmGrant(payload) : false;
    if(!approved)throw reviewRequired("GRANT_REVIEW_REQUIRED","Capability grant was not approved.");
    return controlPlane.command({...payload, mainProcessReviewed:true});
  });
}

module.exports = {registerProjectChecksIpc};
