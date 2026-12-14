"use strict";
const {runSettingsSnapshot}=require("../project-workflow/unified-project-settings");
const {validateRunPolicySnapshot}=require("../project-workflow/authoritative-records");
function uiWorkflowPolicy(project){
 const value=runSettingsSnapshot(project,"PROJECT",{planningMode:"generate",executionMode:"steps",finalVerificationEnabled:true,enabledFinalChecks:["UI_QUALITY","FUNCTIONAL"],finalCheckScope:"whole",finalCheckBehavior:"independent_audit",verificationParticipation:"ai"});
 return structuredClone(validateRunPolicySnapshot(value));
}
module.exports={uiWorkflowPolicy};
