"use strict";
const INTERRUPTION_CODES=new Set(["OPERATION_STOPPED","turn_interrupted","ADMISSION_INTERRUPTED","usage_limit_exceeded","authentication_required","PROJECT_CHECK_TURN_UNCONFIRMED"]);
const ADMISSION_PAUSE_CODES=new Set(["ADMISSION_CLOSED","PROVIDER_ACCESS_BLOCKED","ACCOUNT_GENERATION_CHANGED","GLOBAL_PAUSE","PROJECT_PAUSE","TASK_PAUSE","PROJECT_NOT_READY","PAUSE_PENDING","NATIVE_CONTROL_GUARD"]);
function executionInterrupted(error){return error?.nativeEffectUnknown===true||INTERRUPTION_CODES.has(error?.code)||ADMISSION_PAUSE_CODES.has(error?.code);}
module.exports={executionInterrupted,ADMISSION_PAUSE_CODES};
