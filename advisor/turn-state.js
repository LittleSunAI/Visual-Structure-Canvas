"use strict";
const PAUSED=new Set(["turn_interrupted","OPERATION_STOPPED","ADMISSION_INTERRUPTED","ADMISSION_CLOSED","PROVIDER_ACCESS_BLOCKED","GLOBAL_PAUSE","PROJECT_PAUSE","TASK_PAUSE","PAUSE_PENDING","usage_limit_exceeded","account_switch_interrupted","application_closing"]);
function failureState(error){return error?.nativeEffectUnknown?"unconfirmed":PAUSED.has(error?.code)?"paused":"failed";}
module.exports={failureState};
