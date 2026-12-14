"use strict";

const {
  validateProjectRunState,
  validateRunEvent
} = require("./authoritative-records");

const RESULT_VERSIONS = Object.freeze({
  THINK: "ThinkerResult.v1",
  EXECUTE: "AuthorResult.v1",
  CHECK: "CheckResult.v1",
  FIX: "CheckAndFixResult.v1"
});

const FINAL_CHECK_BY_ROLE = Object.freeze({
  finalSpec: "SPEC",
  finalFunctional: "FUNCTIONAL",
  finalUiQuality: "UI_QUALITY",
  finalSafety: "SAFETY",
  finalPerformance: "PERFORMANCE"
});

const TERMINAL_WORK_STATES = new Set(["DONE", "CANCELLED"]);

function lifecycleError(message, code = "PROJECT_LIFECYCLE_INVALID_TRANSITION") {
  const error = new Error(message);
  error.code = code;
  return error;
}

function assert(condition, message, code) {
  if (!condition) throw lifecycleError(message, code);
}

function plainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function exactObject(value, required, allowed, label) {
  assert(plainObject(value), `${label} must be an object.`);
  for (const field of required) assert(Object.prototype.hasOwnProperty.call(value, field), `${label}.${field} is required.`);
  for (const field of Object.keys(value)) assert(allowed.includes(field), `${label}.${field} is not allowed.`);
  return value;
}

function nonEmpty(value, label) {
  assert(typeof value === "string" && value.trim().length > 0, `${label} must be a non-empty string.`);
  return value;
}

function stringArray(value, label, {nonEmptyItems = true} = {}) {
  assert(Array.isArray(value), `${label} must be an array.`);
  for (let index = 0; index < value.length; index += 1) {
    assert(typeof value[index] === "string", `${label}[${index}] must be a string.`);
    if (nonEmptyItems) nonEmpty(value[index], `${label}[${index}]`);
  }
  return value;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function removeActive(state, workItemId) {
  state.activeWorkItemIds = state.activeWorkItemIds.filter(id => id !== workItemId);
  if (state.mutationLease?.workItemId === workItemId) delete state.mutationLease;
}

function addActive(state, workItemId) {
  if (!state.activeWorkItemIds.includes(workItemId)) state.activeWorkItemIds.push(workItemId);
}

function cancelDependentWork(state, blockedWorkItemId, at) {
  const cancelled = new Set([blockedWorkItemId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const work of Object.values(state.workItems)) {
      if (cancelled.has(work.workItemId) || TERMINAL_WORK_STATES.has(work.state)
        || !work.dependsOn.some(dependencyId => cancelled.has(dependencyId))) continue;
      work.state = "CANCELLED";
      work.updatedAt = at;
      delete work.waitReason;
      removeActive(state, work.workItemId);
      cancelled.add(work.workItemId);
      changed = true;
    }
  }
}

function makeTransition(previous, mutate, eventInput, context) {
  const next = clone(previous);
  mutate(next);
  if(next.status==="NEEDS_ATTENTION"&&next.controlIntent){delete next.pauseRequested;delete next.interruptRequested;}
  next.stateRevision = previous.stateRevision + 1;
  next.updatedAt = context.at;
  const event = {
    schemaVersion: "RunEvent.v1",
    eventId: context.createId("event"),
    projectId: previous.projectId,
    taskId: previous.taskId,
    runId: previous.runId,
    type: eventInput.type,
    // A transition event identifies the state produced by this transition.
    // Most transitions stay in the same generation, but strict verification
    // failures intentionally open a new generation before returning to TECH.
    generation: next.generation,
    expectedStateRevision: previous.stateRevision,
    at: context.at
  };
  if (eventInput.workItemId) event.workItemId = eventInput.workItemId;
  if (eventInput.payload && Object.keys(eventInput.payload).length) event.payload = eventInput.payload;
  if (eventInput.payloadRef) event.payloadRef = eventInput.payloadRef;
  validateProjectRunState(next);
  validateRunEvent(event);
  return {state: next, event, expectedStateRevision: previous.stateRevision};
}

function reducerContext(context) {
  assert(plainObject(context), "Reducer context is required.", "PROJECT_LIFECYCLE_CONFIGURATION_INVALID");
  const at = nonEmpty(context.at, "context.at");
  assert(!Number.isNaN(Date.parse(at)), "context.at must be an ISO date-time.", "PROJECT_LIFECYCLE_CONFIGURATION_INVALID");
  assert(typeof context.createId === "function", "context.createId is required.", "PROJECT_LIFECYCLE_CONFIGURATION_INVALID");
  return {at, createId: prefix => nonEmpty(context.createId(prefix), `generated ${prefix} id`), dispatch: context.dispatch || null};
}

function validateQuestion(question) {
  exactObject(question, ["kind", "prompt", "options"], ["kind", "prompt", "options", "recommendedOptionId", "recommendationReason"], "result.question");
  assert(["input", "choice"].includes(question.kind), "result.question.kind must be input or choice.");
  nonEmpty(question.prompt, "result.question.prompt");
  assert(Array.isArray(question.options), "result.question.options must be an array.");
  if (question.kind === "input") {
    assert(question.options.length === 0, "An input question cannot contain options.");
    assert(question.recommendedOptionId === undefined || question.recommendedOptionId === null, "An input question cannot recommend an option.");
  } else {
    assert(question.options.length >= 2, "A choice question requires at least two options.");
    const ids = new Set();
    for (let index = 0; index < question.options.length; index += 1) {
      const option = question.options[index];
      exactObject(option, ["id", "label", "how", "pros", "cons", "consequences"], ["id", "label", "how", "pros", "cons", "consequences"], `result.question.options[${index}]`);
      for (const field of ["id", "label", "how"]) nonEmpty(option[field], `result.question.options[${index}].${field}`);
      for (const field of ["pros", "cons", "consequences"]) {
        if (Array.isArray(option[field])) stringArray(option[field], `result.question.options[${index}].${field}`, {nonEmptyItems:false});
        else nonEmpty(option[field], `result.question.options[${index}].${field}`);
      }
      assert(!ids.has(option.id), `Duplicate question option id ${option.id}.`);
      ids.add(option.id);
    }
    if (question.recommendedOptionId !== undefined && question.recommendedOptionId !== null) {
      nonEmpty(question.recommendedOptionId, "result.question.recommendedOptionId");
      assert(ids.has(question.recommendedOptionId), "recommendedOptionId must name a question option.");
      nonEmpty(question.recommendationReason, "result.question.recommendationReason");
    }
  }
  return question;
}

function validateRoleResult(item, result) {
  const expectedVersion = RESULT_VERSIONS[item.kind];
  assert(expectedVersion, `WorkItem kind ${item.kind} has no role result contract.`);
  if (item.kind === "THINK") {
    exactObject(result, ["schemaVersion", "status"], ["schemaVersion", "status", "summary", "question", "reason"], "result");
    assert(result.schemaVersion === expectedVersion, `THINK requires ${expectedVersion}.`);
    assert(item.role==="thinker"?["complete","continue","ask"].includes(result.status):["complete","continue"].includes(result.status), "Project THINK status is invalid.");
    if (["complete","continue"].includes(result.status)) nonEmpty(result.summary, "result.summary");
    if (result.status === "ask") validateQuestion(result.question);
    return result;
  }
  if (item.kind === "EXECUTE") {
    exactObject(result, ["schemaVersion", "status"], ["schemaVersion", "status", "summary", "reason"], "result");
    assert(result.schemaVersion === expectedVersion, `EXECUTE requires ${expectedVersion}.`);
    assert(["complete", "continue"].includes(result.status), "Executor status must be complete or continue.");
    nonEmpty(result.summary, "result.summary");
    return result;
  }
  if (item.kind === "CHECK") {
    exactObject(result, ["schemaVersion", "status"], ["schemaVersion", "status", "evidence", "issues", "reason"], "result");
    assert(result.schemaVersion === expectedVersion, `CHECK requires ${expectedVersion}.`);
    assert(["pass", "revise"].includes(result.status), "CheckResult status must be pass or revise.");
    const evidence = stringArray(result.evidence || [], "result.evidence");
    const issues = result.issues || [];
    assert(Array.isArray(issues), "result.issues must be an array.");
    if (result.status === "pass") {
      assert(evidence.length > 0, "CheckResult pass requires evidence.");
      assert(issues.length === 0, "CheckResult pass requires empty issues.");
    } else if (result.status === "revise") {
      assert(issues.length > 0, "CheckResult revise requires issues.");
      issues.forEach((issue, index) => {
        exactObject(issue, ["problem", "expected", "evidence"], ["problem", "expected", "evidence", "scope"], `result.issues[${index}]`);
        nonEmpty(issue.problem, `result.issues[${index}].problem`);
        nonEmpty(issue.expected, `result.issues[${index}].expected`);
        nonEmpty(issue.evidence, `result.issues[${index}].evidence`);
        if (issue.scope !== undefined) assert(typeof issue.scope === "string", `result.issues[${index}].scope must be a string.`);
      });
    }
    return result;
  }
  exactObject(result, ["schemaVersion", "status"], ["schemaVersion", "status", "summary", "evidence", "reason", "issues"], "result");
  assert(result.schemaVersion === expectedVersion, `FIX requires ${expectedVersion}.`);
  assert(["clean", "fixed", "revise"].includes(result.status), "CheckAndFixResult status must be clean, fixed or revise.");
  if (result.status === "clean" || result.status === "fixed" || result.status === "revise") {
    nonEmpty(result.summary, "result.summary");
    assert(stringArray(result.evidence || [], "result.evidence").length > 0, `CheckAndFixResult ${result.status} requires evidence.`);
  }
  if(result.status==="revise"){
    assert(Array.isArray(result.issues)&&result.issues.length>0,"CheckAndFixResult revise requires issues.");
    result.issues.forEach((issue,index)=>{exactObject(issue,["problem","expected","evidence"],["problem","expected","evidence","scope"],`result.issues[${index}]`);for(const field of ["problem","expected","evidence"])nonEmpty(issue[field],`result.issues[${index}].${field}`);});
  }
  return result;
}

function validateDispatch(state, item, dispatch) {
  assert(dispatch?.type === "DISPATCH_STARTED", "Role result has no matching DISPATCH_STARTED event.");
  assert(dispatch.projectId === state.projectId && dispatch.taskId === state.taskId && dispatch.runId === state.runId, "Dispatch identity does not match the run.");
  assert(dispatch.workItemId === item.workItemId && dispatch.generation === state.generation, "Dispatch does not match the current WorkItem generation.");
  assert(dispatch.payload?.attemptNo === item.attemptNo, "Dispatch attempt does not match the current WorkItem attempt.");
  nonEmpty(dispatch.payload?.invokeKey, "dispatch.payload.invokeKey");
}

function finalCheckType(item) {
  return FINAL_CHECK_BY_ROLE[item.role] || null;
}

function finalCheckItem(verdict,workItemId){return verdict?.itemResults?.find(item=>item.workItemId===workItemId)||null;}
function setFinalCheckItem(verdict,item,status,at,evidenceRef=null){
  const scoped=finalCheckItem(verdict,item.workItemId);if(scoped){scoped.status=status;scoped.updatedAt=at;if(evidenceRef)scoped.evidenceRef=evidenceRef;return;}
  if(verdict?.workItemId===item.workItemId&&!verdict.itemResults){verdict.status=status;verdict.updatedAt=at;if(evidenceRef)verdict.evidenceRef=evidenceRef;}
}
function refreshFinalCheckAggregate(state,check,at){
  const verdict=state.finalChecks[check];if(!verdict?.itemResults?.length)return;
  const accepted=state.settingsSnapshot.finalCheckBehavior==="check_and_fix"?"CLEAN":"PASS",statuses=verdict.itemResults.map(item=>item.status);
  if(statuses.every(status=>status===accepted)){verdict.status=accepted;verdict.evidenceRef=verdict.itemResults.map(item=>item.evidenceRef).filter(Boolean).at(-1);}
  else if(statuses.includes("REVISE"))verdict.status="REVISE";
  else if(statuses.includes("BLOCKED"))verdict.status="BLOCKED";
  else if(statuses.includes("FIXED"))verdict.status="FIXED";
  else if(statuses.includes("RUNNING"))verdict.status="RUNNING";
  else verdict.status="PENDING";
  verdict.updatedAt=at;
}

function causeLevel(stage) {
  if (stage === "SOURCE_IDEA_CHECK") return "IDEA";
  if (stage === "TECH") return "TECH";
  if (stage === "PLAN") return "PLAN";
  if (["EXECUTION", "FINAL_CHECKS", "VERIFICATION_PLAN_CHECKS"].includes(stage)) return "CANDIDATE";
  return "UNKNOWN";
}

function acceptedFinalChecks(state) {
  const finalVerificationEnabled=state.settingsSnapshot.finalVerificationEnabled??state.settingsSnapshot.enabledChecks.length>0;
  if(!finalVerificationEnabled)return false;
  const accepted = state.settingsSnapshot.finalCheckBehavior === "check_and_fix" ? "CLEAN" : "PASS";
  if (!state.candidateRef) return false;
  const values = state.settingsSnapshot.enabledChecks.map(check => state.finalChecks[check]);
  return values.every(check => check && check.status === accepted && check.candidateRevision === state.candidateRef.revision)
    && new Set(values.map(check => check.sweep)).size === 1;
}

function pendingWork(state) {
  return Object.values(state.workItems).some(item => !TERMINAL_WORK_STATES.has(item.state));
}

function advanceStage(state) {
  if (state.status !== "RUNNING" || state.activeWorkItemIds.length || pendingWork(state)) return "READY_SUCCESSOR";
  const from = state.stage;
  if (from === "SOURCE_IDEA_CHECK") state.stage = "TECH";
  else if (from === "TECH" || from === "PLAN" || from === "DIRECT_ORDER") return "READY_DOCUMENT_ACTIVATION";
  else if (from === "EXECUTION") {
    if(state.settingsSnapshot.specificationWorkflowVersion===1&&state.settingsSnapshot.usePlan){
      if(state.specificationSet?.phase!=="READY")return "SPECIFICATIONS_PENDING";
      if(!Object.values(state.workItems).some(item=>item.kind==="EXECUTE"&&item.state==="DONE"))return "EXECUTION_PENDING";
    }
    const finalVerificationEnabled=state.settingsSnapshot.finalVerificationEnabled??state.settingsSnapshot.enabledChecks.length>0;
    if(!finalVerificationEnabled)return "READY_TO_COMPLETE";
    state.stage=state.settingsSnapshot.verificationPlanEnabled?"VERIFICATION_PLAN_CHECKS":"FINAL_CHECKS";
  }
  else if (from === "FINAL_CHECKS") {
    if (!acceptedFinalChecks(state)) return "FINAL_CHECKS_PENDING";
    return "READY_TO_COMPLETE";
  } else if (from === "VERIFICATION_PLAN_CHECKS") {
    const pending=state.userAcceptance?.items?.find(item=>item.status==="PENDING");
    if(pending){state.userAcceptance.activeAcceptanceId=pending.acceptanceId;state.status="WAITING";return "WAITING_USER_ACCEPTANCE";}
    state.stage="FINAL_CHECKS";
  }
  return state.stage === from ? "READY_SUCCESSOR" : `${from}_TO_${state.stage}`;
}

function commandEvent(type, command, transition, fromStage, toStage, workItemId = null) {
  const payload = {command, transition, fromStage, toStage};
  return {type, workItemId, payload};
}

function validateQueueDefinition(work) {
  exactObject(
    work,
    ["kind", "role", "targetRef", "objective", "expectedOutcome", "dependsOn", "resourceKeys", "mutating", "contextKey", "pinned", "grantRef"],
    ["kind", "role", "targetRef", "objective", "expectedOutcome", "dependsOn", "resourceKeys", "mutating", "contextKey", "pinned", "grantRef", "specificationContext"],
    "command.work"
  );
  assert(["THINK", "EXECUTE", "CHECK", "FIX"].includes(work.kind), "command.work.kind is invalid.");
  for (const field of ["role", "targetRef", "objective", "expectedOutcome", "contextKey", "grantRef"]) nonEmpty(work[field], `command.work.${field}`);
  stringArray(work.dependsOn, "command.work.dependsOn");
  stringArray(work.resourceKeys, "command.work.resourceKeys");
  assert(typeof work.mutating === "boolean", "command.work.mutating must be boolean.");
  assert(plainObject(work.pinned), "command.work.pinned must be an object.");
  if(work.specificationContext!==undefined){
    exactObject(work.specificationContext,["epoch","purpose"],["epoch","purpose","unitId","inputRefs"],"command.work.specificationContext");
    assert(Number.isSafeInteger(work.specificationContext.epoch)&&work.specificationContext.epoch>0,"specificationContext.epoch must be positive.");
    assert(["AUTHOR","CHECK","ANALYZE","EDIT","SET_CHECK","EXECUTE","RESULT_CHECK"].includes(work.specificationContext.purpose),"specificationContext.purpose is invalid.");
    if(work.specificationContext.unitId!==undefined)nonEmpty(work.specificationContext.unitId,"specificationContext.unitId");
    if(work.specificationContext.inputRefs!==undefined)stringArray(work.specificationContext.inputRefs,"specificationContext.inputRefs");
  }
}

function validateQueueCompatibility(state, work) {
  const authorStage = ["SOURCE_IDEA_CHECK", "TECH", "PLAN"].includes(state.stage);
  if (authorStage) {
    assert(state.route === "PROJECT", `${state.stage} work requires route PROJECT.`);
    const author = work.kind === "THINK" && work.role === "thinker";
    const checker = work.kind === "CHECK" && !work.mutating
      && (work.role === "documentChecker" || (state.stage === "PLAN" && work.role === "stepVerifier"));
    assert(author || checker, `${work.kind}/${work.role} is incompatible with stage ${state.stage}.`);
    return;
  }
  if (state.stage === "EXECUTION") {
    const specification = work.specificationContext;
    const specWork = state.settingsSnapshot.specificationWorkflowVersion===1 && specification
      && ((work.kind==="THINK"&&["specAuthor","specAnalyzer","specEditor"].includes(work.role))
        ||(work.kind==="CHECK"&&work.role==="documentChecker"&&!work.mutating));
    const executor = work.kind === "EXECUTE" && work.role === "executor";
    const stepChecker = work.kind === "CHECK" && work.role === "stepVerifier" && !work.mutating
      && state.route === "PROJECT" && state.settingsSnapshot.usePlan
      && state.settingsSnapshot.executionMode === "steps" && state.settingsSnapshot.stepCheckEnabled;
    assert(specWork || executor || stepChecker, `${work.kind}/${work.role} is incompatible with stage EXECUTION.`);
    return;
  }
  if (state.stage === "FINAL_CHECKS") {
    const check = finalCheckType(work);
    assert(check && state.settingsSnapshot.enabledChecks.includes(check), `${work.kind}/${work.role} is not an enabled final check.`);
    if (state.settingsSnapshot.finalCheckScope === "items") {
      assert(state.route === "PROJECT" && state.settingsSnapshot.usePlan, "Final-check item scope requires a planned PROJECT run.");
    }
    if (state.settingsSnapshot.finalCheckBehavior === "independent_audit") {
      assert(work.kind === "CHECK" && !work.mutating, "independent_audit requires a read-only CHECK WorkItem.");
    } else {
      assert(work.kind === "FIX" && work.mutating, "check_and_fix requires a mutating FIX WorkItem.");
    }
    return;
  }
  if (state.stage === "VERIFICATION_PLAN_CHECKS") {
    assert(state.route === "PROJECT" && state.settingsSnapshot.verificationPlanEnabled, "Verification work requires an enabled PROJECT verification plan.");
    assert(work.kind === "CHECK" && work.role === "documentChecker" && !work.mutating, "Verification plan work requires a read-only documentChecker CHECK.");
    return;
  }
  throw lifecycleError(`WorkItems cannot be queued at stage ${state.stage}.`);
}

function refreshWaitingStatus(state) {
  const stillWaiting = Boolean(state.pendingQuestion)
    || Boolean(state.userAcceptance?.activeAcceptanceId)
    || Object.values(state.workItems).some(item => item.state === "WAITING");
  state.status = stillWaiting ? "WAITING" : "RUNNING";
}

function inFlightWork(state) {
  return state.activeWorkItemIds
    .map(workItemId => state.workItems[workItemId])
    .filter(item => item && ["RUNNING", "CHECKING"].includes(item.state));
}

function finishStopped(state,at){
  state.status="STOPPED";
  for(const item of Object.values(state.workItems))if(!TERMINAL_WORK_STATES.has(item.state)){item.state="CANCELLED";item.updatedAt=at;delete item.waitReason;}
  state.activeWorkItemIds=[];
  delete state.mutationLease;delete state.pauseRequested;delete state.interruptRequested;delete state.pendingQuestion;delete state.activeIncident;
  if(state.userAcceptance)delete state.userAcceptance.activeAcceptanceId;
}

function reduceProjectCommand(currentState, command, rawContext) {
  const context = reducerContext(rawContext);
  validateProjectRunState(currentState);
  exactObject(command, ["type"], ["type", "work", "workItemId", "invokeKey", "promptId", "promptVersion", "promptHash", "result", "documentField", "documentRef", "executionBasis", "nextStage", "questionId", "questionRevision", "answerRef", "unblockConditionRef", "decision", "evidenceRef", "incidentKind", "reason", "retryIssue", "acceptanceItems", "acceptanceId", "action", "comment", "commentRef", "defer", "specificationSet", "unitId", "artifactRef", "purpose", "phase", "executorWorkItemId", "thinkerWorkItemId", "blockedReceiptRef", "issueId", "source", "commandId", "expectedControlRevision"], "command");
  const fromStage = currentState.stage;

  if(command.type==="CONTROL_FAILED"){
    exactObject(command,["type","reason"],["type","reason"],"command");
    const transition=makeTransition(currentState,state=>{delete state.resumeRequestedAt;state.controlError=String(command.reason).slice(0,1000);},commandEvent("RUN_PAUSED","CONTROL_FAILED","CONTROL_FAILED",fromStage,fromStage),context);
    return {transitions:[transition],state:transition.state,transition:"CONTROL_FAILED"};
  }

  if(command.type==="CONTROL_RETRY_WAIT"){
    exactObject(command,["type","reason"],["type","reason"],"command");
    if(!currentState.resumeRequestedAt)return {transitions:[],state:currentState,transition:"CONTROL_RETRY_NOT_PENDING"};
    if(currentState.controlError===String(command.reason).slice(0,1000))return {transitions:[],state:currentState,transition:"CONTROL_RETRY_UNCHANGED"};
    const transition=makeTransition(currentState,state=>{state.controlError=String(command.reason).slice(0,1000);},commandEvent("RUN_RESUME_REQUESTED","CONTROL_RETRY_WAIT","CONTROL_RETRY_WAIT",fromStage,fromStage),context);
    return {transitions:[transition],state:transition.state,transition:"CONTROL_RETRY_WAIT"};
  }

  if(command.type==="FINISH_RESUME"){
    exactObject(command,["type"],["type"],"command");
    assert(!currentState.controlIntent,"A newer hold superseded continuation.");
    assert(!currentState.executionStopProofRequired,"Native stop proof is still required.");
    const transition=makeTransition(currentState,state=>{delete state.resumeRequestedAt;delete state.controlError;},commandEvent("RUN_RESUMED","FINISH_RESUME","RUN_RESUMED",fromStage,fromStage),context);
    return {transitions:[transition],state:transition.state,transition:"RUN_RESUMED"};
  }

  if(command.type==="REQUEST_RESUME"){
    exactObject(command,["type"],["type"],"command");
    assert(!["COMPLETED","STOPPED"].includes(currentState.status),"A terminal run cannot resume.");
    if(currentState.resumeRequestedAt||!currentState.controlIntent&&["RUNNING","WAITING"].includes(currentState.status))return {transitions:[],state:currentState,transition:"RESUME_ALREADY_REQUESTED"};
    const transition=makeTransition(currentState,state=>{
      state.controlIntent=state.controlIntent||{action:"PAUSE",source:"USER",requestedAt:context.at};
      state.resumeRequestedAt=context.at;
      delete state.controlError;
    },commandEvent("RUN_RESUME_REQUESTED","REQUEST_RESUME","RUN_RESUME_REQUESTED",fromStage,fromStage),context);
    return {transitions:[transition],state:transition.state,transition:"RUN_RESUME_REQUESTED"};
  }

  if(command.type==="SETTLE_INTERRUPTED_RECOVERY"){
    exactObject(command,["type","workItemId"],["type","workItemId"],"command");
    const item=currentState.workItems[command.workItemId];
    assert(currentState.controlIntent&&currentState.activeIncident?.kind==="UNKNOWN_MUTATING_EFFECT"&&item?.state==="WAITING"&&item.waitReason==="RECOVERY"&&!currentState.activeWorkItemIds.length&&!currentState.mutationLease,"Interrupted recovery requires a held, inactive assignment.");
    const transition=makeTransition(currentState,state=>{
      const next=state.workItems[item.workItemId];next.waitReason="INTERRUPTED";next.attemptNo=Math.max(0,next.attemptNo-1);next.updatedAt=context.at;
      state.activeIncident.status="RESOLVED";state.status="PAUSED";delete state.pauseRequested;delete state.interruptRequested;
    },commandEvent("WORK_INTERRUPTED","SETTLE_INTERRUPTED_RECOVERY","WORK_INTERRUPTED",fromStage,fromStage,item.workItemId),context);
    return {transitions:[transition],state:transition.state,transition:"WORK_INTERRUPTED"};
  }

  if(command.type==="CONFIRM_EXECUTION_STOP"){
    exactObject(command,["type","expectedControlRevision"],["type","expectedControlRevision"],"command");
    assert(currentState.executionStopProofRequired&&(currentState.executionControl?.revision||0)===command.expectedControlRevision&&!inFlightWork(currentState).length&&!currentState.mutationLease,"Stop confirmation requires its exact inactive execution revision.");
    const transition=makeTransition(currentState,state=>{delete state.executionStopProofRequired;},commandEvent("RUN_PAUSED","CONFIRM_EXECUTION_STOP","EXECUTION_STOP_CONFIRMED",fromStage,fromStage),context);
    return {transitions:[transition],state:transition.state,transition:"EXECUTION_STOP_CONFIRMED"};
  }

  if(command.type==="SET_EXECUTION_CONTROL"){
    exactObject(command,["type","commandId","expectedControlRevision","action"],["type","commandId","expectedControlRevision","action"],"command");
    const prior=currentState.executionControl,revision=prior?.revision||0;
    assert(typeof command.commandId==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,239}$/u.test(command.commandId),"Invalid execution command identity.");
    assert(["PAUSE_BOUNDARY","INTERRUPT_NOW","CONTINUE"].includes(command.action),"Invalid general execution action.");
    if(prior?.commandId===command.commandId){
      assert(prior.action===command.action&&command.expectedControlRevision===prior.revision-1,"Execution command payload changed.","PROJECT_EXECUTION_COMMAND_CONFLICT");
      return {transitions:[],state:currentState,transition:"EXECUTION_CONTROL_REPLAYED"};
    }
    assert(Number.isSafeInteger(command.expectedControlRevision)&&command.expectedControlRevision===revision,"Execution control revision changed.","PROJECT_EXECUTION_CONTROL_CONFLICT");
    assert(!["COMPLETED","STOPPED"].includes(currentState.status),"A terminal execution cannot be continued or held.");
    assert(currentState.controlIntent?.action!=="STOP","Terminal cancellation cannot be replaced by resumable control.");
    const active=Boolean(inFlightWork(currentState).length||currentState.mutationLease);
    const control={revision:revision+1,commandId:command.commandId,action:command.action,acceptedAt:context.at};
    const eventType=command.action==="CONTINUE"?"RUN_RESUME_REQUESTED":command.action==="INTERRUPT_NOW"?"RUN_INTERRUPT_REQUESTED":"RUN_PAUSE_REQUESTED";
    const event=commandEvent(eventType,"SET_EXECUTION_CONTROL",command.action,fromStage,fromStage);
    event.payload.executionControl=control;
    const transition=makeTransition(currentState,state=>{
      state.executionControl=control;delete state.controlError;delete state.resumeRequestedAt;
      if(command.action==="CONTINUE"){
        // A soft hold has not interrupted the current turn. Releasing it does
        // not restart that turn. An already requested interrupt is irreversible:
        // continuation remains pending until native reconciliation proves idle.
        if(active&&currentState.interruptRequested!==true&&!currentState.executionStopProofRequired){delete state.controlIntent;delete state.pauseRequested;}
        else {state.controlIntent=state.controlIntent||{action:"PAUSE",source:"USER",requestedAt:context.at};state.resumeRequestedAt=context.at;}
      }else{
        state.controlIntent={action:"PAUSE",source:"USER",requestedAt:context.at};
        if(command.action==="INTERRUPT_NOW")state.executionStopProofRequired=true;
        if(active){state.pauseRequested=true;if(command.action==="INTERRUPT_NOW")state.interruptRequested=true;}
        else if(state.status!=="NEEDS_ATTENTION"){state.status="PAUSED";delete state.pauseRequested;delete state.interruptRequested;}
      }
    },event,context);
    return {transitions:[transition],state:transition.state,transition:command.action};
  }

  if(command.type==="HOLD_RUN"){
    exactObject(command,["type","action","source"],["type","action","source"],"command");
    assert(["PAUSE","STOP"].includes(command.action)&&["USER","APP_CLOSE"].includes(command.source),"Invalid run control intent.");
    assert(!["COMPLETED","STOPPED"].includes(currentState.status),"A terminal run cannot be held.");
    if(!currentState.resumeRequestedAt&&(currentState.controlIntent?.action==="STOP"||currentState.controlIntent?.action===command.action&&currentState.controlIntent.source===command.source))return {transitions:[],state:currentState,transition:"ALREADY_REQUESTED"};
    if(command.source==="APP_CLOSE"&&currentState.controlIntent?.source==="USER"){
      if(inFlightWork(currentState).length||currentState.mutationLease){
        const transition=makeTransition(currentState,state=>{delete state.resumeRequestedAt;state.pauseRequested=true;state.interruptRequested=true;state.executionStopProofRequired=true;},commandEvent("RUN_INTERRUPT_REQUESTED","HOLD_RUN","APP_CLOSE_DRAIN_USER_HOLD",fromStage,fromStage),context);
        return {transitions:[transition],state:transition.state,transition:"APP_CLOSE_DRAIN_USER_HOLD"};
      }
      if(!currentState.resumeRequestedAt)return {transitions:[],state:currentState,transition:"USER_INTENT_PRESERVED"};
      const transition=makeTransition(currentState,state=>{delete state.resumeRequestedAt;},commandEvent("RUN_PAUSE_REQUESTED","HOLD_RUN","APP_CLOSE_CANCELLED_RESUME",fromStage,fromStage),context);
      return {transitions:[transition],state:transition.state,transition:"APP_CLOSE_CANCELLED_RESUME"};
    }
    const active=Boolean(inFlightWork(currentState).length||currentState.mutationLease);
    const eventType=command.action==="STOP"?(active?"RUN_INTERRUPT_REQUESTED":currentState.status==="NEEDS_ATTENTION"?"RUN_INTERRUPT_REQUESTED":"RUN_PAUSED"):active?"RUN_PAUSE_REQUESTED":currentState.status==="NEEDS_ATTENTION"?"RUN_PAUSE_REQUESTED":"RUN_PAUSED";
    const transition=makeTransition(currentState,state=>{
      state.controlIntent={action:command.action,source:command.source,requestedAt:context.at};
      if(active||Object.values(currentState.workItems).some(item=>item.attemptNo>0||item.waitReason==='INTERRUPTED'))state.executionStopProofRequired=true;
      delete state.resumeRequestedAt;
      delete state.controlError;
      if(command.action==="STOP"){
        if(active){state.pauseRequested=true;state.interruptRequested=true;}
        else if(state.status!=="NEEDS_ATTENTION"){state.status="PAUSED";delete state.pauseRequested;delete state.interruptRequested;}
      }else if(active){state.pauseRequested=true;state.interruptRequested=true;}
      else if(state.status!=="NEEDS_ATTENTION"){state.status="PAUSED";delete state.pauseRequested;delete state.interruptRequested;}
    },commandEvent(eventType,"HOLD_RUN",eventType,fromStage,fromStage),context);
    return {transitions:[transition],state:transition.state,transition:eventType};
  }

  if (command.type === "ACTIVATE_DOCUMENT") {
    exactObject(command, ["type", "documentField", "documentRef"], ["type", "documentField", "documentRef", "executionBasis", "nextStage"], "command");
    assert(currentState.status === "RUNNING", `Cannot activate a document while run is ${currentState.status}.`);
    assert(currentState.activeWorkItemIds.length === 0 && !pendingWork(currentState) && !currentState.mutationLease, "Document activation requires a safe boundary with no pending or active work.");
    assert(["techManifest", "planManifest", "verificationPlan", "directOrder"].includes(command.documentField), `Unsupported document field ${command.documentField}.`);
    nonEmpty(command.documentRef, "command.documentRef");
    if (command.documentField === "techManifest") {
      assert(currentState.route === "PROJECT" && currentState.stage === "TECH", "TECH activation requires a PROJECT run at TECH.");
      assert(Boolean(command.executionBasis) !== currentState.settingsSnapshot.usePlan, "TECH activation requires executionBasis exactly when usePlan=false.");
    } else if (command.documentField === "planManifest") {
      assert(currentState.route === "PROJECT" && currentState.stage === "PLAN" && currentState.settingsSnapshot.usePlan, "PLAN activation requires a planned PROJECT run at PLAN.");
      assert(plainObject(command.executionBasis), "PLAN activation requires executionBasis.");
    } else if (command.documentField === "directOrder") {
      assert(currentState.route === "DIRECT" && currentState.stage === "DIRECT_ORDER", "DirectOrder activation requires a DIRECT run at DIRECT_ORDER.");
      assert(plainObject(command.executionBasis), "DirectOrder activation requires executionBasis.");
    } else {
      assert(currentState.route === "PROJECT" && currentState.settingsSnapshot.verificationPlanEnabled, "Verification plan activation requires an enabled PROJECT verification plan.");
      assert(command.nextStage === undefined || ["TECH", "PLAN", "EXECUTION"].includes(command.nextStage), "Verification plan nextStage is invalid.");
      if (command.nextStage === "PLAN") {
        assert(currentState.stage === "TECH" && currentState.settingsSnapshot.usePlan, "Verification plan can advance to PLAN only from TECH for a planned run.");
        assert(command.executionBasis === undefined, "PLAN will create the execution basis after it is accepted.");
      } else if (command.nextStage === "EXECUTION") {
        assert(currentState.stage === "TECH" && plainObject(command.executionBasis), "Verification plan can advance to EXECUTION only with an execution basis from TECH.");
      } else {
        assert(command.executionBasis === undefined, "Verification plan activation cannot replace executionBasis without advancing to EXECUTION.");
      }
    }
    const toStage = command.documentField === "verificationPlan" ? command.nextStage || fromStage
      : command.documentField === "techManifest" && currentState.settingsSnapshot.usePlan ? "PLAN"
      : "EXECUTION";
    const transitionName = command.documentField === "verificationPlan" ? "VERIFICATION_PLAN_ACTIVATED" : `${fromStage}_TO_${toStage}`;
    const transition = makeTransition(currentState, state => {
      state.documentRefs[command.documentField] = command.documentRef;
      if(command.documentField==="verificationPlan"&&state.userAcceptance?.verificationPlanRef!==command.documentRef)delete state.userAcceptance;
      if(state.specificationSet&&["techManifest","planManifest"].includes(command.documentField))state.specificationSet.phase="STALE";
      if (command.executionBasis) state.executionBasis = clone(command.executionBasis);
      if(command.documentField==="techManifest")resolveOpenIssuesByCause(state,"TECH",context.at);
      if(command.documentField==="planManifest")resolveOpenIssuesByCause(state,"PLAN",context.at);
      if (command.documentField === "techManifest") state.stage = state.settingsSnapshot.usePlan ? "PLAN" : "EXECUTION";
      else if (["planManifest", "directOrder"].includes(command.documentField)) state.stage = "EXECUTION";
      else if (command.documentField === "verificationPlan" && command.nextStage) state.stage = command.nextStage;
    }, commandEvent("BASIS_ACTIVATED", "ACTIVATE_DOCUMENT", transitionName, fromStage, toStage), context);
    return {transitions: [transition], state: transition.state, transition: transitionName};
  }

  if (command.type === "QUEUE_WORK") {
    validateQueueDefinition(command.work);
    assert(currentState.status === "RUNNING", `Cannot queue work while run is ${currentState.status}.`);
    for (const dependencyId of command.work.dependsOn) assert(currentState.workItems[dependencyId], `Unknown dependency ${dependencyId}.`);
    validateQueueCompatibility(currentState, command.work);
    const workItemId = context.createId("work");
    const transition = makeTransition(currentState, state => {
      const finalIssues=command.work.kind==="EXECUTE"&&state.stage==="EXECUTION"&&state.settingsSnapshot.executionMode==="whole"
        ?Object.values(state.issues).filter(issue=>issue.status==="OPEN"&&issue.causeLevel==="CANDIDATE"&&finalCheckType(state.workItems[issue.sourceWorkItemId])).map(issue=>issue.issueId)
        :[];
      state.workItems[workItemId] = {
        ...clone(command.work), workItemId, state: "QUEUED", attemptNo: 0,
        currentIssueIds: finalIssues, createdAt: context.at, updatedAt: context.at
      };
      const check = state.stage === "FINAL_CHECKS" ? finalCheckType(state.workItems[workItemId]) : null;
      if (check) {
        assert(state.settingsSnapshot.enabledChecks.includes(check), `${check} is not enabled for this run.`);
        assert(state.candidateRef, "Final check work requires candidateRef.");
        const sameCandidate = Object.values(state.finalChecks).filter(item => item.candidateRevision === state.candidateRef.revision && !["STALE", "FIXED"].includes(item.status));
        const sweep = sameCandidate.length ? Math.max(...sameCandidate.map(item => item.sweep)) : Math.max(0, ...Object.values(state.finalChecks).map(item => item.sweep)) + 1;
        const current=state.finalChecks[check],sameSweep=current&&current.candidateRevision===state.candidateRef.revision&&current.sweep===sweep&&!["STALE","FIXED","REVISE","BLOCKED"].includes(current.status);
        if(!sameSweep)state.finalChecks[check]={workItemId,status:"PENDING",sweep,candidateRevision:state.candidateRef.revision,itemResults:[],updatedAt:context.at};
        else if(!Array.isArray(state.finalChecks[check].itemResults)){const previous=state.workItems[state.finalChecks[check].workItemId];state.finalChecks[check].itemResults=[{workItemId:state.finalChecks[check].workItemId,targetRef:previous.targetRef,status:state.finalChecks[check].status,...(state.finalChecks[check].evidenceRef?{evidenceRef:state.finalChecks[check].evidenceRef}:{}),updatedAt:state.finalChecks[check].updatedAt}];}
        state.finalChecks[check].itemResults.push({workItemId,targetRef:state.workItems[workItemId].targetRef,status:"PENDING",updatedAt:context.at});
      }
    }, commandEvent("WORK_QUEUED", "QUEUE_WORK", "WORK_QUEUED", fromStage, fromStage, workItemId), context);
    return {transitions: [transition], state: transition.state, transition: "WORK_QUEUED", workItemId};
  }

  if(command.type==="INIT_SPEC_SET"){
    exactObject(command,["type","specificationSet"],["type","specificationSet"],"command");
    assert(currentState.stage==="EXECUTION"&&currentState.route==="PROJECT"&&currentState.settingsSnapshot.usePlan&&currentState.settingsSnapshot.specificationWorkflowVersion===1,"Specification set requires a new planned PROJECT execution.");
    assert(!currentState.specificationSet||currentState.specificationSet.phase==="STALE","Only a stale specification set can be replaced.");
    const value=clone(command.specificationSet);
    assert(value&&value.epoch===(currentState.specificationSet?.epoch||0)+1&&value.phase==="BUILDING"&&value.basisRevision===currentState.executionBasis?.basisRevision,"Initial specification set is invalid.");
    assert(value.techRef===currentState.documentRefs.techManifest&&value.planRef===currentState.documentRefs.planManifest,"Specification set inputs do not match the active basis.");
    assert(value.units&&Object.keys(value.units).length>0,"Specification set requires at least one unit.");
    const transition=makeTransition(currentState,state=>{state.specificationSet=value;},commandEvent("SPEC_SET_INITIALIZED","INIT_SPEC_SET","SPEC_SET_INITIALIZED",fromStage,fromStage),context);
    transition.event.payload.specificationEpoch=value.epoch;return {transitions:[transition],state:transition.state,transition:"SPEC_SET_INITIALIZED"};
  }

  if(command.type==="BIND_SPEC_ARTIFACT"){
    exactObject(command,["type","purpose","artifactRef"],["type","purpose","artifactRef","unitId","phase"],"command");
    const set=currentState.specificationSet;assert(set&&set.phase!=="STALE","An active specification set is required.");
    assert(["draft","accepted","analysis"].includes(command.purpose),"Specification artifact purpose is invalid.");nonEmpty(command.artifactRef,"command.artifactRef");
    if(command.purpose!=="analysis"){nonEmpty(command.unitId,"command.unitId");assert(set.units[command.unitId],`Unknown specification unit ${command.unitId}.`);}
    if(command.purpose==="accepted")assert(Object.values(currentState.workItems).some(item=>item.state==="DONE"&&item.specificationContext?.epoch===set.epoch&&item.specificationContext?.purpose==="CHECK"&&item.specificationContext?.unitId===command.unitId&&item.specificationContext.inputRefs?.includes(command.artifactRef)),"A specification revision can be accepted only after its matching check passed.");
    const transition=makeTransition(currentState,state=>{const next=state.specificationSet;if(command.purpose==="analysis")next.analysisRef=command.artifactRef;else if(command.purpose==="draft"){next.units[command.unitId].draftRef=command.artifactRef;for(const item of Object.values(state.workItems)){if(item.specificationContext?.epoch!==next.epoch||TERMINAL_WORK_STATES.has(item.state))continue;if(item.specificationContext.purpose==="CHECK"&&item.specificationContext.unitId===command.unitId)item.specificationContext.inputRefs=[next.techRef,next.planRef,command.artifactRef];if(item.specificationContext.purpose==="SET_CHECK")item.specificationContext.inputRefs=[...(next.analysisRef?[next.analysisRef]:[]),...Object.values(next.units).map(unit=>unit.draftRef||unit.acceptedRef).filter(Boolean)];}}else{next.units[command.unitId].acceptedRef=command.artifactRef;for(const item of Object.values(state.workItems))if(item.specificationContext?.epoch===next.epoch&&item.specificationContext?.purpose==="SET_CHECK"&&!TERMINAL_WORK_STATES.has(item.state))item.specificationContext.inputRefs=[...(next.analysisRef?[next.analysisRef]:[]),...Object.values(next.units).map(unit=>unit.draftRef||unit.acceptedRef).filter(Boolean)];}if(command.phase)next.phase=command.phase;},commandEvent("SPEC_ARTIFACT_BOUND","BIND_SPEC_ARTIFACT","SPEC_ARTIFACT_BOUND",fromStage,fromStage),context);
    transition.event.payload.specificationEpoch=set.epoch;if(command.unitId)transition.event.payload.specificationUnitId=command.unitId;return {transitions:[transition],state:transition.state,transition:"SPEC_ARTIFACT_BOUND"};
  }

  if(command.type==="ACCEPT_SPEC_SET"){
    exactObject(command,["type"],["type"],"command");const set=currentState.specificationSet;assert(set&&set.phase!=="STALE","An active specification set is required.");
    const reviewing=set.phase==="REVIEWING";
    assert(Object.values(set.units).every(unit=>unit.acceptedRef),"Every specification unit must be independently accepted.");
    if(currentState.settingsSnapshot.specConsistencyEnabled&&Object.keys(set.units).length>1)assert(set.analysisRef&&["EDITING","REVIEWING"].includes(set.phase),"Enabled consistency analysis must finish before the specification set can be accepted.");
    if(reviewing){const inputRefs=[...(set.analysisRef?[set.analysisRef]:[]),...Object.values(set.units).map(unit=>unit.draftRef||unit.acceptedRef).filter(Boolean)];assert(Object.values(currentState.workItems).some(item=>item.state==="DONE"&&item.specificationContext?.epoch===set.epoch&&item.specificationContext?.purpose==="SET_CHECK"&&inputRefs.every(reference=>item.specificationContext.inputRefs?.includes(reference))),"Edited specifications require a matching completed set check.");}
    const transition=makeTransition(currentState,state=>{if(reviewing)for(const unit of Object.values(state.specificationSet.units))if(unit.draftRef)unit.acceptedRef=unit.draftRef;state.specificationSet.phase="READY";},commandEvent("SPEC_SET_ACCEPTED","ACCEPT_SPEC_SET","SPEC_SET_READY",fromStage,fromStage),context);
    transition.event.payload.specificationEpoch=set.epoch;return {transitions:[transition],state:transition.state,transition:"SPEC_SET_READY"};
  }

  if(command.type==="INVALIDATE_SPEC_SET"){
    exactObject(command,["type","reason"],["type","reason"],"command");assert(currentState.specificationSet,"A specification set is required.");nonEmpty(command.reason,"command.reason");
    const transition=makeTransition(currentState,state=>{state.specificationSet.phase="STALE";state.status="NEEDS_ATTENTION";},commandEvent("SPEC_SET_INVALIDATED","INVALIDATE_SPEC_SET","SPEC_SET_STALE",fromStage,fromStage),context);
    transition.event.payload.reason=command.reason;transition.event.payload.specificationEpoch=currentState.specificationSet.epoch;return {transitions:[transition],state:transition.state,transition:"SPEC_SET_STALE"};
  }

  if(command.type==="WAIT_ADMISSION"){
    exactObject(command,["type","workItemId","reason"],["type","workItemId","reason"],"command");
    assert(["CAPACITY","TRANSPORT","BASELINE"].includes(command.reason),"WAIT_ADMISSION reason must be CAPACITY, TRANSPORT or BASELINE.");
    const item=currentState.workItems[command.workItemId];assert(item&&(["QUEUED","REVISING"].includes(item.state)||(item.state==="WAITING"&&["CAPACITY","TRANSPORT","BASELINE"].includes(item.waitReason))),"WAIT_ADMISSION requires queued, revising, or admission-waiting work.");
    const transition=makeTransition(currentState,state=>{const next=state.workItems[item.workItemId];next.state="WAITING";next.waitReason=command.reason;next.updatedAt=context.at;removeActive(state,item.workItemId);state.status="WAITING";},commandEvent("RUN_WAITING","WAIT_ADMISSION",`WAITING_${command.reason}`,fromStage,fromStage,item.workItemId),context);
    transition.event.payload.waitReason=command.reason;return {transitions:[transition],state:transition.state,transition:`WAITING_${command.reason}`,workItemId:item.workItemId};
  }

  if(command.type==="RESUME_ADMISSION"){
    exactObject(command,["type","workItemId"],["type","workItemId"],"command");const item=currentState.workItems[command.workItemId];
    assert(["RUNNING","WAITING"].includes(currentState.status)&&!currentState.controlIntent&&!currentState.pauseRequested&&!currentState.interruptRequested&&!currentState.resumeRequestedAt&&item?.state==="WAITING"&&["CAPACITY","TRANSPORT","BASELINE"].includes(item.waitReason),"RESUME_ADMISSION requires an admission-waiting WorkItem in an unheld run.");
    const transition=makeTransition(currentState,state=>{const next=state.workItems[item.workItemId];next.state="QUEUED";delete next.waitReason;next.updatedAt=context.at;state.status="RUNNING";},commandEvent("WORK_QUEUED","RESUME_ADMISSION","ADMISSION_RESUMED",fromStage,fromStage,item.workItemId),context);
    return {transitions:[transition],state:transition.state,transition:"ADMISSION_RESUMED",workItemId:item.workItemId};
  }

  if(command.type==="RESUME_INTERRUPTED"){
    exactObject(command,["type","workItemId"],["type","workItemId"],"command");
    const item=currentState.workItems[command.workItemId];
    assert(currentState.status==="RUNNING"&&item?.state==="WAITING"&&item.waitReason==="INTERRUPTED","RESUME_INTERRUPTED requires an interrupted WorkItem in a resumed run.");
    const transition=makeTransition(currentState,state=>{const next=state.workItems[item.workItemId];next.state="QUEUED";delete next.waitReason;next.updatedAt=context.at;},commandEvent("WORK_QUEUED","RESUME_INTERRUPTED","INTERRUPTED_WORK_RESUMED",fromStage,fromStage,item.workItemId),context);
    return {transitions:[transition],state:transition.state,transition:"INTERRUPTED_WORK_RESUMED",workItemId:item.workItemId};
  }

  if(command.type==="CLOSE_ADMISSION"){
    exactObject(command,["type"],["type"],"command");
    assert(!["STOPPED","COMPLETED"].includes(currentState.status),"CLOSE_ADMISSION requires a non-terminal run.");
    const transition=makeTransition(currentState,state=>{state.admissionClosed=true;for(const item of Object.values(state.workItems))if(["QUEUED","REVISING","WAITING"].includes(item.state)){item.state="CANCELLED";delete item.waitReason;item.updatedAt=context.at;}state.activeWorkItemIds=state.activeWorkItemIds.filter(id=>["RUNNING","CHECKING"].includes(state.workItems[id]?.state));},commandEvent("ADMISSION_CLOSED","CLOSE_ADMISSION","ADMISSION_CLOSED",fromStage,fromStage),context);
    return {transitions:[transition],state:transition.state,transition:"ADMISSION_CLOSED"};
  }

  if (command.type === "DISPATCH_WORK") {
    exactObject(command, ["type", "workItemId", "invokeKey", "promptId", "promptVersion", "promptHash"], ["type", "workItemId", "invokeKey", "promptId", "promptVersion", "promptHash"], "command");
    assert(currentState.status === "RUNNING", `Cannot dispatch work while run is ${currentState.status}.`);
    assert(currentState.pauseRequested!==true,"Cannot dispatch new work after pause or stop was requested.");
    assert(!currentState.admissionClosed,"Cannot dispatch work after admission is closed.");
    const item = currentState.workItems[command.workItemId];
    assert(item, `Unknown WorkItem ${command.workItemId}.`);
    assert(["QUEUED", "REVISING"].includes(item.state), `WorkItem ${item.workItemId} cannot dispatch from ${item.state}.`);
    for (const dependencyId of item.dependsOn) assert(currentState.workItems[dependencyId]?.state === "DONE", `Dependency ${dependencyId} is not DONE.`);
    if(currentState.stage==="EXECUTION"&&item.kind==="EXECUTE"&&currentState.settingsSnapshot.specificationWorkflowVersion===1&&currentState.settingsSnapshot.usePlan){
      const set=currentState.specificationSet,unitId=item.specificationContext?.unitId;
      assert(set?.phase==="READY","Planned execution requires a READY specification set.");
      assert(item.specificationContext?.purpose==="EXECUTE"&&unitId&&set.units[unitId]?.acceptedRef,"Executor is not bound to an accepted specification revision.");
      assert(item.specificationContext.inputRefs?.includes(set.units[unitId].acceptedRef),"Executor specification input is stale or missing.");
    }
    if(currentState.stage==="EXECUTION"&&item.role==="stepVerifier"&&item.specificationContext?.purpose==="RESULT_CHECK"){
      const set=currentState.specificationSet,unitId=item.specificationContext.unitId;
      assert(set?.phase==="READY"&&set.units[unitId]?.acceptedRef,"Step result check requires the accepted specification set.");
      assert(item.specificationContext.inputRefs?.includes(set.units[unitId].acceptedRef),"Step result check is not bound to the executor specification revision.");
    }
    const profile = currentState.settingsSnapshot.projectRoleProfiles[item.role];
    assert(profile, `No model profile is configured for role ${item.role}.`);
    if (item.mutating) {
      assert(item.resourceKeys.length > 0, "Mutating WorkItem requires resourceKeys.");
      assert(!currentState.mutationLease || currentState.mutationLease.workItemId === item.workItemId, "Another WorkItem owns the mutation lease.");
    }
    const attemptNo = item.attemptNo + 1;
    const transition = makeTransition(currentState, state => {
      const nextItem = state.workItems[item.workItemId];
      nextItem.state = "RUNNING";
      nextItem.attemptNo = attemptNo;
      nextItem.modelProfileSnapshot = {role: item.role, modelId: profile.modelId, reasoningEffort: profile.reasoningEffort, settingsRevision: currentState.settingsSnapshot.promptSelectionRevision, pinnedAt: context.at};
      delete nextItem.waitReason;
      nextItem.updatedAt = context.at;
      addActive(state, item.workItemId);
      if (item.mutating) state.mutationLease = {workItemId: item.workItemId, resourceKeys: [...item.resourceKeys], ownerEpoch: currentState.stateRevision + 1, acquiredAt: context.at};
      const check = finalCheckType(item);
      if(check&&state.finalChecks[check]){setFinalCheckItem(state.finalChecks[check],item,"RUNNING",context.at);refreshFinalCheckAggregate(state,check,context.at);}
    }, {
      type: "DISPATCH_STARTED", workItemId: item.workItemId,
      payload: {
        command: "DISPATCH_WORK", transition: "WORK_RUNNING", invokeKey: nonEmpty(command.invokeKey, "command.invokeKey"),
        attemptNo, promptId: nonEmpty(command.promptId, "command.promptId"), promptVersion: nonEmpty(command.promptVersion, "command.promptVersion"), promptHash: nonEmpty(command.promptHash,"command.promptHash"),
        modelId: profile.modelId, reasoningEffort: profile.reasoningEffort, fromStage, toStage: fromStage
      }
    }, context);
    return {transitions: [transition], state: transition.state, transition: "WORK_RUNNING", workItemId: item.workItemId};
  }

  if (command.type === "ANSWER_QUESTION") {
    exactObject(command, ["type", "questionId", "questionRevision", "answerRef"], ["type", "questionId", "questionRevision", "answerRef"], "command");
    assert(currentState.status === "WAITING" && currentState.pendingQuestion, "ANSWER_QUESTION requires a pending question.");
    assert(command.questionId === currentState.pendingQuestion.questionId, "questionId does not match pendingQuestion.");
    assert(command.questionRevision === currentState.pendingQuestion.revision, "questionRevision does not match pendingQuestion.");
    nonEmpty(command.answerRef, "command.answerRef");
    const waiting = Object.values(currentState.workItems).filter(item => item.state === "WAITING" && item.waitReason === "USER");
    assert(waiting.length === 1, "pendingQuestion must have exactly one USER-waiting WorkItem.");
    const item = waiting[0];
    const transition = makeTransition(currentState, state => {
      const nextItem = state.workItems[item.workItemId];
      nextItem.state = "QUEUED";
      delete nextItem.waitReason;
      nextItem.updatedAt = context.at;
      delete state.pendingQuestion;
      refreshWaitingStatus(state);
    }, {
      type: "QUESTION_ANSWERED",
      workItemId: item.workItemId,
      payload: {command: "ANSWER_QUESTION", transition: "QUESTION_ANSWERED_WORK_REQUEUED", questionId: command.questionId, fromStage, toStage: fromStage},
      payloadRef: command.answerRef
    }, context);
    return {transitions: [transition], state: transition.state, transition: "QUESTION_ANSWERED_WORK_REQUEUED", workItemId: item.workItemId};
  }

  if(command.type==="REGISTER_USER_ACCEPTANCE"){
    exactObject(command,["type","acceptanceItems"],["type","acceptanceItems","defer"],"command");
    assert(currentState.schemaVersion==="ProjectRunState.v2"&&currentState.stage==="VERIFICATION_PLAN_CHECKS"&&currentState.status==="RUNNING","REGISTER_USER_ACCEPTANCE requires a running v2 verification-plan stage.");
    assert(currentState.settingsSnapshot.finalVerificationEnabled&&currentState.settingsSnapshot.verificationPlanEnabled&&currentState.settingsSnapshot.verificationParticipation==="userAndAi","User acceptance is not enabled for this run.");
    assert(!currentState.userAcceptance,"User acceptance is already registered.");
    assert(Array.isArray(command.acceptanceItems)&&command.acceptanceItems.length>0,"command.acceptanceItems must be non-empty.");
    const ids=new Set(),numbers=new Set();
    for(const [index,value] of command.acceptanceItems.entries()){
      exactObject(value,["acceptanceId","checkNumber","action","expected"],["acceptanceId","checkNumber","action","expected"],`command.acceptanceItems[${index}]`);
      nonEmpty(value.acceptanceId,`command.acceptanceItems[${index}].acceptanceId`);nonEmpty(value.action,`command.acceptanceItems[${index}].action`);nonEmpty(value.expected,`command.acceptanceItems[${index}].expected`);
      assert(Number.isSafeInteger(value.checkNumber)&&value.checkNumber>0,`command.acceptanceItems[${index}].checkNumber must be positive.`);assert(!ids.has(value.acceptanceId)&&!numbers.has(value.checkNumber),"User acceptance items must be unique.");ids.add(value.acceptanceId);numbers.add(value.checkNumber);
    }
    assert(command.defer===undefined||typeof command.defer==="boolean","command.defer must be boolean.");
    const shouldWait=command.defer!==true&&!pendingWork(currentState)&&currentState.activeWorkItemIds.length===0;
    const transition=makeTransition(currentState,state=>{state.userAcceptance={verificationPlanRef:state.documentRefs.verificationPlan,candidateRevision:state.candidateRef.revision,items:command.acceptanceItems.map(value=>({...clone(value),status:"PENDING",history:[],updatedAt:context.at}))};if(shouldWait){state.userAcceptance.activeAcceptanceId=state.userAcceptance.items[0].acceptanceId;state.status="WAITING";}},{type:shouldWait?"USER_ACCEPTANCE_OPENED":"USER_ACCEPTANCE_REGISTERED",payload:{command:"REGISTER_USER_ACCEPTANCE",transition:shouldWait?"RUN_WAITING_USER_ACCEPTANCE":"USER_ACCEPTANCE_REGISTERED",...(shouldWait?{acceptanceId:command.acceptanceItems[0].acceptanceId,waitReason:"USER"}:{}),fromStage,toStage:fromStage}},context);
    return {transitions:[transition],state:transition.state,transition:shouldWait?"RUN_WAITING_USER_ACCEPTANCE":"USER_ACCEPTANCE_REGISTERED"};
  }

  if(command.type==="RESOLVE_USER_ACCEPTANCE"){
    exactObject(command,["type","acceptanceId","action","evidenceRef"],["type","acceptanceId","action","evidenceRef"],"command");
    assert(currentState.status==="WAITING"&&currentState.stage==="VERIFICATION_PLAN_CHECKS"&&currentState.userAcceptance?.activeAcceptanceId,"RESOLVE_USER_ACCEPTANCE requires an active acceptance card.");
    assert(["passed","skipped"].includes(command.action),"User acceptance action must be passed or skipped.");nonEmpty(command.evidenceRef,"command.evidenceRef");assert(command.acceptanceId===currentState.userAcceptance.activeAcceptanceId,"acceptanceId does not match the active card.");
    const transition=makeTransition(currentState,state=>{const acceptance=state.userAcceptance,item=acceptance.items.find(value=>value.acceptanceId===command.acceptanceId);item.status=command.action==="passed"?"PASSED":"SKIPPED";item.history.push({action:command.action,evidenceRef:command.evidenceRef,candidateRevision:state.candidateRef.revision,at:context.at});item.updatedAt=context.at;resolveIssueIds(state,Object.values(state.issues).filter(issue=>issue.status==="OPEN"&&issue.scope===`user-acceptance:${item.checkNumber}`).map(issue=>issue.issueId),context.at);const pending=acceptance.items.find(value=>value.status==="PENDING");if(pending){acceptance.activeAcceptanceId=pending.acceptanceId;state.status="WAITING";}else{delete acceptance.activeAcceptanceId;state.status="RUNNING";state.stage="FINAL_CHECKS";}},{type:"USER_ACCEPTANCE_RECORDED",payload:{command:"RESOLVE_USER_ACCEPTANCE",transition:"USER_ACCEPTANCE_RECORDED",acceptanceId:command.acceptanceId,acceptanceAction:command.action,fromStage,toStage:currentState.userAcceptance.items.filter(value=>value.status==="PENDING").length>1?fromStage:"FINAL_CHECKS"},payloadRef:command.evidenceRef},context);
    return {transitions:[transition],state:transition.state,transition:transition.state.status==="WAITING"?"NEXT_USER_ACCEPTANCE":"USER_ACCEPTANCE_COMPLETE"};
  }

  if(command.type==="COMMENT_USER_ACCEPTANCE"){
    exactObject(command,["type","acceptanceId","comment","commentRef"],["type","acceptanceId","comment","commentRef"],"command");
    assert(currentState.status==="WAITING"&&currentState.stage==="VERIFICATION_PLAN_CHECKS"&&currentState.userAcceptance?.activeAcceptanceId,"COMMENT_USER_ACCEPTANCE requires an active acceptance card.");
    assert(command.acceptanceId===currentState.userAcceptance.activeAcceptanceId,"acceptanceId does not match the active card.");nonEmpty(command.comment,"command.comment");nonEmpty(command.commentRef,"command.commentRef");
    const workItemId=context.createId("work"),issueId=context.createId("issue"),active=currentState.userAcceptance.items.find(value=>value.acceptanceId===command.acceptanceId);
    const transition=makeTransition(currentState,state=>{const acceptance=state.userAcceptance,item=acceptance.items.find(value=>value.acceptanceId===command.acceptanceId);item.history.push({action:"commented",evidenceRef:command.commentRef,candidateRevision:state.candidateRef.revision,at:context.at});item.updatedAt=context.at;delete acceptance.activeAcceptanceId;state.stage="EXECUTION";state.status="RUNNING";state.issues[issueId]={issueId,taskId:state.taskId,runId:state.runId,sourceWorkItemId:workItemId,criterionRef:`${acceptance.verificationPlanRef}#check=${item.checkNumber}`,problem:command.comment,expected:item.expected,evidenceRef:command.commentRef,scope:`user-acceptance:${item.checkNumber}`,severity:"MEDIUM",causeLevel:"CANDIDATE",status:"OPEN",candidateRevision:state.candidateRef.revision,createdAt:context.at,updatedAt:context.at};state.workItems[workItemId]={workItemId,kind:"EXECUTE",role:"executor",targetRef:`${acceptance.verificationPlanRef}#user-check=${item.checkNumber}`,objective:JSON.stringify({userComment:command.comment,action:item.action,expected:item.expected}),expectedOutcome:"Замечание пользователя исправлено и результат готов к повторным AI-проверкам и той же карточке приёмки.",dependsOn:[],resourceKeys:[`project:${state.projectId}:product`],mutating:true,contextKey:`${state.runId}:user-acceptance-fix:${item.checkNumber}:${item.history.length}`,pinned:{transferRevision:state.transferRevision,documentRevision:state.transferRevision,baselineRevision:state.baselineRef.revision,basisRevision:state.executionBasis.basisRevision},grantRef:"project-grants/executor.write.v1",currentIssueIds:[issueId],state:"QUEUED",attemptNo:0,createdAt:context.at,updatedAt:context.at};},{type:"USER_ACCEPTANCE_COMMENTED",workItemId,payload:{command:"COMMENT_USER_ACCEPTANCE",transition:"USER_ACCEPTANCE_COMMENT_TO_EXECUTOR",acceptanceId:command.acceptanceId,acceptanceAction:"commented",issueIds:[issueId],fromStage,toStage:"EXECUTION"},payloadRef:command.commentRef},context);
    return {transitions:[transition],state:transition.state,transition:"USER_ACCEPTANCE_COMMENT_TO_EXECUTOR",workItemId};
  }

  if (command.type === "UNBLOCK_WORK") {
    exactObject(command, ["type", "workItemId", "unblockConditionRef"], ["type", "workItemId", "unblockConditionRef"], "command");
    assert(currentState.status === "WAITING", "UNBLOCK_WORK requires a WAITING run.");
    nonEmpty(command.unblockConditionRef, "command.unblockConditionRef");
    const item = currentState.workItems[command.workItemId];
    assert(item, `Unknown WorkItem ${command.workItemId}.`);
    assert(item.state === "WAITING" && item.waitReason === "BLOCKED", `WorkItem ${item.workItemId} is not waiting on a BLOCKED condition.`);
    const transition = makeTransition(currentState, state => {
      const nextItem = state.workItems[item.workItemId];
      nextItem.state = "QUEUED";
      delete nextItem.waitReason;
      nextItem.updatedAt = context.at;
      refreshWaitingStatus(state);
    }, {
      type: "WORK_QUEUED",
      workItemId: item.workItemId,
      payload: {command: "UNBLOCK_WORK", transition: "BLOCK_CLEARED_WORK_REQUEUED", evidenceRef: command.unblockConditionRef, fromStage, toStage: fromStage}
    }, context);
    return {transitions: [transition], state: transition.state, transition: "BLOCK_CLEARED_WORK_REQUEUED", workItemId: item.workItemId};
  }

  if(command.type==="RECONCILE_LEGACY_BLOCKED_EXECUTOR"){
    exactObject(command,["type","executorWorkItemId","thinkerWorkItemId","blockedReceiptRef","issueId"],["type","executorWorkItemId","thinkerWorkItemId","blockedReceiptRef","issueId"],"command");
    assert(currentState.projectId==="p-c14b2"&&currentState.taskId==="implementation-70c8be83547f916902138f94"&&currentState.runId==="run-10061cd03ac319de99128a8464a083b12d6d8201","Legacy repair is restricted to the confirmed run.");
    assert(currentState.stage==="TECH"&&currentState.status==="NEEDS_ATTENTION"&&currentState.activeIncident?.kind==="DISPATCH_FAILED"&&currentState.activeIncident.status==="OPEN"&&String(currentState.activeIncident.evidenceRef||"").includes("PROJECT_CONTEXT_REQUIRED_MISSING"),"Confirmed legacy incident is no longer active.");
    assert(!currentState.pauseRequested&&!currentState.interruptRequested&&!currentState.activeIncident.pauseOnResolve&&!currentState.pendingQuestion&&currentState.activeWorkItemIds.length===0&&!currentState.mutationLease,"Legacy repair must preserve user pause, stop and active work.");
    const executor=currentState.workItems[command.executorWorkItemId],thinker=currentState.workItems[command.thinkerWorkItemId],issue=currentState.issues[command.issueId];
    assert(executor?.role==="executor"&&executor.kind==="EXECUTE"&&executor.state==="DONE"&&thinker?.role==="thinker"&&thinker.state==="WAITING"&&thinker.waitReason==="RECOVERY"&&thinker.currentIssueIds.includes(command.issueId),"Legacy executor and artificial thinker branch do not match.");
    assert(issue?.sourceWorkItemId===executor.workItemId&&issue.status==="OPEN"&&issue.evidenceRef===command.blockedReceiptRef,"Legacy issue does not match the original executor receipt.");
    const transition=makeTransition(currentState,state=>{
      const resumed=state.workItems[executor.workItemId];resumed.state="QUEUED";resumed.currentIssueIds=[];resumed.updatedAt=context.at;delete resumed.waitReason;
      for(const work of Object.values(state.workItems))if(work.workItemId===thinker.workItemId||work.dependsOn?.includes(thinker.workItemId)){work.state="CANCELLED";work.updatedAt=context.at;delete work.waitReason;}
      state.issues[command.issueId].status="RESOLVED";state.issues[command.issueId].updatedAt=context.at;
      state.activeIncident.status="RESOLVED";state.stage="EXECUTION";state.status="RUNNING";state.generation+=1;
    },{type:"RUN_RESUMED",workItemId:executor.workItemId,payload:{command:"RECONCILE_LEGACY_BLOCKED_EXECUTOR",transition:"LEGACY_EXECUTOR_CONTINUED",fromStage,toStage:"EXECUTION",evidenceRef:command.blockedReceiptRef,issueIds:[command.issueId]}},context);
    return {transitions:[transition],state:transition.state,transition:"LEGACY_EXECUTOR_CONTINUED",workItemId:executor.workItemId};
  }

  if (command.type === "RECOVER_WORK") {
    exactObject(command, ["type", "workItemId", "decision", "evidenceRef"], ["type", "workItemId", "decision", "evidenceRef", "incidentKind", "retryIssue", "continuationThreadId"], "command");
    assert(["REDISPATCH", "WAIT_CAPACITY", "WAIT_TRANSIENT", "NEEDS_ATTENTION"].includes(command.decision), "RECOVER_WORK decision is invalid.");
    nonEmpty(command.evidenceRef, "command.evidenceRef");
    if(command.retryIssue!==undefined){assert(command.decision==="REDISPATCH","retryIssue is only valid for REDISPATCH.");exactObject(command.retryIssue,["problem","expected","evidence"],["problem","expected","evidence"],"command.retryIssue");for(const field of ["problem","expected","evidence"])nonEmpty(command.retryIssue[field],`command.retryIssue.${field}`);}
    const item = currentState.workItems[command.workItemId];
    assert(item && item.state === "RUNNING" && currentState.activeWorkItemIds.includes(item.workItemId), "RECOVER_WORK requires an active RUNNING WorkItem.");
    if (command.decision === "REDISPATCH"&&item.mutating)nonEmpty(command.continuationThreadId,"command.continuationThreadId");
    const transition = makeTransition(currentState, state => {
      const nextItem=state.workItems[item.workItemId];
      removeActive(state,item.workItemId);
      if(command.decision === "REDISPATCH") {
        if(command.retryIssue){
          let issueId=Object.values(state.issues).find(issue=>issue.sourceWorkItemId===nextItem.workItemId&&issue.status==="OPEN"&&issue.problem===command.retryIssue.problem&&issue.expected===command.retryIssue.expected&&issue.evidenceRef===command.retryIssue.evidence)?.issueId;
          if(!issueId){issueId=context.createId("issue");state.issues[issueId]={issueId,taskId:state.taskId,runId:state.runId,sourceWorkItemId:nextItem.workItemId,criterionRef:nextItem.targetRef,problem:command.retryIssue.problem,expected:command.retryIssue.expected,evidenceRef:command.retryIssue.evidence,severity:"MEDIUM",causeLevel:causeLevel(state.stage),status:"OPEN",createdAt:context.at,updatedAt:context.at};}
          if(!nextItem.currentIssueIds.includes(issueId))nextItem.currentIssueIds.push(issueId);
        }
        nextItem.state="QUEUED";delete nextItem.waitReason;nextItem.updatedAt=context.at;state.status="RUNNING";
      } else if(command.decision === "WAIT_CAPACITY") {
        nextItem.state="WAITING";nextItem.waitReason="CAPACITY";nextItem.attemptNo=Math.max(0,nextItem.attemptNo-1);nextItem.updatedAt=context.at;state.status="WAITING";
      } else if(command.decision === "WAIT_TRANSIENT") {
        nextItem.state="WAITING";nextItem.waitReason="TRANSPORT";nextItem.attemptNo=Math.max(0,nextItem.attemptNo-1);nextItem.updatedAt=context.at;state.status="WAITING";
      } else {
        nextItem.state="WAITING";nextItem.waitReason="RECOVERY";nextItem.updatedAt=context.at;state.status="NEEDS_ATTENTION";
        const pauseOnResolve=state.pauseRequested===true;
        delete state.pauseRequested;delete state.interruptRequested;
        state.activeIncident={incidentId:context.createId("incident"),kind:command.incidentKind||"UNKNOWN_MUTATING_EFFECT",evidenceRef:command.evidenceRef,status:"OPEN",createdAt:context.at,...(pauseOnResolve?{pauseOnResolve:true}:{})};
      }
    }, {
      type:command.decision === "REDISPATCH" ? "WORK_QUEUED" : "RUN_WAITING",
      workItemId:item.workItemId,
      payload:{command:"RECOVER_WORK",transition:command.decision,evidenceRef:command.evidenceRef,...(command.decision==="WAIT_CAPACITY"?{waitReason:"CAPACITY"}:command.decision==="WAIT_TRANSIENT"?{waitReason:"TRANSPORT"}:{}),...(command.decision==="NEEDS_ATTENTION"&&currentState.pauseRequested===true?{pauseOnResolve:true}:{}),...(command.retryIssue?{retryIssue:command.retryIssue}:{}),fromStage,toStage:fromStage}
    }, context);
    return {transitions:[transition],state:transition.state,transition:command.decision,workItemId:item.workItemId};
  }

  if(command.type==="RECONCILE_RECOVERY_RESULT"){
    assert(!currentState.executionStopProofRequired,"Native stop proof is required before replay or releasing a hold.");
    exactObject(command,["type","workItemId","evidenceRef"],["type","workItemId","evidenceRef"],"command");nonEmpty(command.evidenceRef,"command.evidenceRef");
    const item=currentState.workItems[command.workItemId];
    assert(currentState.status==="NEEDS_ATTENTION"&&currentState.activeIncident?.status==="OPEN","RECONCILE_RECOVERY_RESULT requires one open recovery incident.");
    assert(item?.state==="WAITING"&&item.waitReason==="RECOVERY","RECONCILE_RECOVERY_RESULT requires its RECOVERY-waiting WorkItem.");
    const transition=makeTransition(currentState,state=>{const next=state.workItems[item.workItemId];next.state="RUNNING";delete next.waitReason;next.updatedAt=context.at;addActive(state,item.workItemId);state.status="RUNNING";state.activeIncident.status="RECONCILING";if(state.activeIncident.pauseOnResolve)state.pauseRequested=true;if(next.mutating)state.mutationLease={workItemId:next.workItemId,resourceKeys:[...next.resourceKeys],ownerEpoch:currentState.stateRevision+1,acquiredAt:context.at};},commandEvent("RUN_RESUMED","RECONCILE_RECOVERY_RESULT","RECOVERY_RESULT_REPLAY",fromStage,fromStage,item.workItemId),context);
    return {transitions:[transition],state:transition.state,transition:"RECOVERY_RESULT_REPLAY",workItemId:item.workItemId};
  }

  if(command.type==="REPLAY_HELD_RESULT"){
    assert(!currentState.executionStopProofRequired,"Native stop proof is required before replay or releasing a hold.");
    exactObject(command,["type","workItemId","evidenceRef"],["type","workItemId","evidenceRef"],"command");
    const item=currentState.workItems[command.workItemId];
    const firstReplay=currentState.status==="PAUSED"&&Boolean(currentState.controlIntent);
    const continuingReplay=["RUNNING","WAITING"].includes(currentState.status)&&!currentState.controlIntent;
    assert((firstReplay||continuingReplay)&&item?.state==="WAITING"&&item.waitReason==="INTERRUPTED"&&(!item.mutating||!currentState.mutationLease),"Held result replay requires a stopped assignment and an explicit resume.");
    nonEmpty(command.evidenceRef,"command.evidenceRef");
    const transition=makeTransition(currentState,state=>{
      const next=state.workItems[item.workItemId];next.state="RUNNING";delete next.waitReason;next.attemptNo+=1;next.updatedAt=context.at;
      addActive(state,item.workItemId);state.status="RUNNING";delete state.controlIntent;delete state.pauseRequested;delete state.interruptRequested;delete state.controlError;
      if(next.mutating)state.mutationLease={workItemId:next.workItemId,resourceKeys:[...next.resourceKeys],ownerEpoch:currentState.stateRevision+1,acquiredAt:context.at};
    },commandEvent("RUN_RESUMED","REPLAY_HELD_RESULT","HELD_RESULT_REPLAY",fromStage,fromStage,item.workItemId),context);
    return {transitions:[transition],state:transition.state,transition:"HELD_RESULT_REPLAY"};
  }

  if(command.type==="RELEASE_HOLD_FOR_REPLAY"){
    assert(!currentState.executionStopProofRequired,"Native stop proof is required before replay or releasing a hold.");
    exactObject(command,["type"],["type"],"command");
    assert(currentState.status==="NEEDS_ATTENTION"&&currentState.activeIncident?.status==="OPEN"&&Boolean(currentState.controlIntent)&&currentState.activeWorkItemIds.length===0&&!currentState.mutationLease,"Recovery hold can be released only for explicit result replay.");
    const transition=makeTransition(currentState,state=>{delete state.controlIntent;},commandEvent("RUN_RESUMED","RELEASE_HOLD_FOR_REPLAY","RECOVERY_REPLAY_AUTHORIZED",fromStage,fromStage),context);
    return {transitions:[transition],state:transition.state,transition:"RECOVERY_REPLAY_AUTHORIZED"};
  }

  if(command.type==="RECONCILE_ACCEPTED_USER_ISSUES"){
    exactObject(command,["type","evidenceRef"],["type","evidenceRef"],"command");nonEmpty(command.evidenceRef,"command.evidenceRef");
    assert(currentState.status==="NEEDS_ATTENTION"&&currentState.activeIncident?.kind==="PLANNER_FAILED"&&currentState.activeIncident.status==="OPEN","RECONCILE_ACCEPTED_USER_ISSUES requires its open planner incident.");
    assert(currentState.userAcceptance&&!currentState.userAcceptance.activeAcceptanceId&&!currentState.userAcceptance.items.some(item=>item.status==="PENDING"),"RECONCILE_ACCEPTED_USER_ISSUES requires completed user acceptance.");
    const acceptedNumbers=new Set(currentState.userAcceptance.items.filter(item=>item.history.some(entry=>["passed","skipped"].includes(entry.action)&&entry.candidateRevision===currentState.candidateRef?.revision)).map(item=>item.checkNumber)),issueIds=Object.values(currentState.issues).filter(issue=>issue.status==="OPEN"&&/^user-acceptance:\d+$/u.test(issue.scope||"")&&acceptedNumbers.has(Number(String(issue.scope).split(":").at(-1)))).map(issue=>issue.issueId);
    assert(issueIds.length>0&&Object.values(currentState.issues).every(issue=>issue.status!=="OPEN"||issueIds.includes(issue.issueId)),"RECONCILE_ACCEPTED_USER_ISSUES only repairs fully accepted legacy user issues.");
    const transition=makeTransition(currentState,state=>{resolveIssueIds(state,issueIds,context.at);state.status="RUNNING";state.activeIncident.status="RESOLVED";},commandEvent("RUN_RESUMED","RECONCILE_ACCEPTED_USER_ISSUES","USER_ACCEPTANCE_ISSUES_RECONCILED",fromStage,fromStage),context);
    return {transitions:[transition],state:transition.state,transition:"USER_ACCEPTANCE_ISSUES_RECONCILED"};
  }

  if(command.type === "RAISE_INCIDENT"){
    exactObject(command,["type","incidentKind","evidenceRef","reason"],["type","incidentKind","evidenceRef","reason"],"command");
    assert(currentState.status==="RUNNING","RAISE_INCIDENT requires a RUNNING run.");
    assert(inFlightWork(currentState).length===0&&!currentState.mutationLease,"RAISE_INCIDENT requires a safe boundary.");
    nonEmpty(command.incidentKind,"command.incidentKind");nonEmpty(command.evidenceRef,"command.evidenceRef");nonEmpty(command.reason,"command.reason");
    const transition=makeTransition(currentState,state=>{state.status="NEEDS_ATTENTION";state.activeIncident={incidentId:context.createId("incident"),kind:command.incidentKind,evidenceRef:command.evidenceRef,status:"OPEN",createdAt:context.at};},{type:"RUN_WAITING",payload:{command:"RAISE_INCIDENT",transition:"NEEDS_ATTENTION",waitReason:"RECOVERY",incidentKind:command.incidentKind,evidenceRef:command.evidenceRef,reason:command.reason,fromStage,toStage:fromStage}},context);
    return {transitions:[transition],state:transition.state,transition:"NEEDS_ATTENTION"};
  }

  if (command.type === "PAUSE") {
    assert(["RUNNING", "WAITING"].includes(currentState.status), `Cannot pause run from ${currentState.status}.`);
    if(inFlightWork(currentState).length||currentState.mutationLease){
      const transition=makeTransition(currentState,state=>{state.pauseRequested=true;},commandEvent("RUN_PAUSE_REQUESTED","PAUSE","RUN_PAUSE_REQUESTED",fromStage,fromStage),context);
      return {transitions:[transition],state:transition.state,transition:"RUN_PAUSE_REQUESTED"};
    }
    const transition = makeTransition(currentState, state => { state.status = "PAUSED"; delete state.pauseRequested; delete state.interruptRequested; }, commandEvent("RUN_PAUSED", "PAUSE", "RUN_PAUSED", fromStage, fromStage), context);
    return {transitions: [transition], state: transition.state, transition: "RUN_PAUSED"};
  }

  if(command.type==="REQUEST_INTERRUPT"){
    exactObject(command,["type"],["type"],"command");
    assert(["RUNNING","WAITING"].includes(currentState.status),"REQUEST_INTERRUPT requires an active or waiting run.");
    if(!inFlightWork(currentState).length&&!currentState.mutationLease){
      const transition=makeTransition(currentState,state=>{state.status="PAUSED";delete state.pauseRequested;delete state.interruptRequested;},commandEvent("RUN_PAUSED","REQUEST_INTERRUPT","RUN_PAUSED",fromStage,fromStage),context);
      return {transitions:[transition],state:transition.state,transition:"RUN_PAUSED"};
    }
    const transition=makeTransition(currentState,state=>{state.pauseRequested=true;state.interruptRequested=true;},commandEvent("RUN_INTERRUPT_REQUESTED","REQUEST_INTERRUPT","RUN_INTERRUPT_REQUESTED",fromStage,fromStage),context);
    return {transitions:[transition],state:transition.state,transition:"RUN_INTERRUPT_REQUESTED"};
  }

  if(command.type==="INTERRUPT_WORK"){
    exactObject(command,["type","workItemId"],["type","workItemId"],"command");
    const item=currentState.workItems[command.workItemId];
    assert(currentState.interruptRequested===true&&item?.state==="RUNNING"&&currentState.activeWorkItemIds.includes(item.workItemId),"INTERRUPT_WORK requires a requested interrupt of active work.");
    const transition=makeTransition(currentState,state=>{const next=state.workItems[item.workItemId];removeActive(state,item.workItemId);next.state="WAITING";next.waitReason="INTERRUPTED";next.attemptNo=Math.max(0,next.attemptNo-1);next.updatedAt=context.at;if(!state.activeWorkItemIds.length&&!state.mutationLease){state.status="PAUSED";delete state.pauseRequested;delete state.interruptRequested;}},commandEvent("WORK_INTERRUPTED","INTERRUPT_WORK","WORK_INTERRUPTED",fromStage,fromStage,item.workItemId),context);
    return {transitions:[transition],state:transition.state,transition:"WORK_INTERRUPTED",workItemId:item.workItemId};
  }

  if (command.type === "RESUME") {
    if((inFlightWork(currentState).length||currentState.mutationLease)&&currentState.controlIntent?.action==="PAUSE"){
      if(currentState.resumeRequestedAt)return {transitions:[],state:currentState,transition:"RESUME_ALREADY_REQUESTED"};
      const transition=makeTransition(currentState,state=>{state.resumeRequestedAt=context.at;},commandEvent("RUN_RESUME_REQUESTED","RESUME","RESUME_AFTER_INTERRUPT",fromStage,fromStage),context);
      return {transitions:[transition],state:transition.state,transition:"RUN_RESUME_REQUESTED"};
    }
    assert(!currentState.executionStopProofRequired,"Cannot resume before exact native process stop proof.");
    assert(!inFlightWork(currentState).length&&!currentState.mutationLease,"Cannot resume before the interrupted work has stopped.");
    const attention=currentState.status==="NEEDS_ATTENTION"&&currentState.activeIncident?.status==="OPEN";
    const failedDispatch=attention&&currentState.activeIncident.kind==="DISPATCH_FAILED";
    assert(currentState.status === "PAUSED"||attention||currentState.controlIntent?.action==="PAUSE"&&["RUNNING","WAITING"].includes(currentState.status), `Cannot resume run from ${currentState.status}.`);
    if(failedDispatch){
      exactObject(command,["type"],["type"],"command");
      const recovering=Object.values(currentState.workItems).filter(item=>item.state==="WAITING"&&item.waitReason==="RECOVERY");
      assert(recovering.length===1&&currentState.activeWorkItemIds.length===0&&!currentState.mutationLease,"Failed dispatch can be resumed only at a safe boundary.");
      const transition=makeTransition(currentState,state=>{
        const next=state.workItems[recovering[0].workItemId];next.state="QUEUED";delete next.waitReason;next.updatedAt=context.at;
        state.activeIncident.status="RESOLVED";state.status="RUNNING";
        delete state.controlIntent;delete state.resumeRequestedAt;delete state.controlError;
      },commandEvent("RUN_RESUMED","RESUME","FAILED_DISPATCH_REQUEUED",fromStage,fromStage,recovering[0].workItemId),context);
      return {transitions:[transition],state:transition.state,transition:"FAILED_DISPATCH_REQUEUED",workItemId:recovering[0].workItemId};
    }
    if(attention){
      const kind=currentState.activeIncident.kind;
      assert(["PLANNER_FAILED","PREPARATION_FAILED","FINAL_CHECK_SWEEP_LIMIT"].includes(kind),`Cannot safely continue ${kind}: the prior result needs a confirmed receipt or manual resolution.`);
      // Initial native admission may already select a queued item before its
      // pinned prompt is read. It is not an executing model attempt to replay.
      const preparationBoundary=kind==="PREPARATION_FAILED"&&currentState.activeWorkItemIds.every(id=>["QUEUED","REVISING"].includes(currentState.workItems[id]?.state));
      assert((currentState.activeWorkItemIds.length===0||preparationBoundary)&&!currentState.mutationLease,"An incident can continue only at a safe boundary.");
      const retryTransition=kind==="FINAL_CHECK_SWEEP_LIMIT"?"EXTRA_CHECK_SWEEP_GRANTED":kind==="PREPARATION_FAILED"?"PREPARATION_RETRY":"PLANNER_RETRY";
      const transition=makeTransition(currentState,state=>{
        state.activeIncident.status="RESOLVED";
        state.status="RUNNING";
        if(kind==="FINAL_CHECK_SWEEP_LIMIT")state.extraCheckSweeps=(state.extraCheckSweeps||0)+1;
        delete state.controlIntent;delete state.pauseRequested;delete state.interruptRequested;delete state.resumeRequestedAt;delete state.controlError;
      },commandEvent("RUN_RESUMED","RESUME",retryTransition,fromStage,fromStage),context);
      return {transitions:[transition],state:transition.state,transition:retryTransition};
    }
    const transition = makeTransition(currentState, state => {
      const waiting=Boolean(state.pendingQuestion||state.userAcceptance?.activeAcceptanceId)
        ||Object.values(state.workItems).some(item=>item.state==="WAITING"&&["CAPACITY","TRANSPORT","BASELINE"].includes(item.waitReason));
      state.status=waiting?"WAITING":"RUNNING";
      delete state.pauseRequested;delete state.interruptRequested;
      delete state.controlIntent;delete state.resumeRequestedAt;delete state.controlError;
    }, commandEvent("RUN_RESUMED", "RESUME", "RUN_RESUMED", fromStage, fromStage), context);
    return {transitions: [transition], state: transition.state, transition: "RUN_RESUMED"};
  }

  if (command.type === "STOP") {
    assert(!["STOPPED", "COMPLETED"].includes(currentState.status), `Cannot stop run from ${currentState.status}.`);
    assert(inFlightWork(currentState).length === 0 && !currentState.mutationLease, "STOP requires a safe boundary with no in-flight work.");
    const transition = makeTransition(currentState, state => finishStopped(state,context.at), commandEvent("RUN_STOPPED", "STOP", "RUN_STOPPED", fromStage, fromStage), context);
    return {transitions: [transition], state: transition.state, transition: "RUN_STOPPED"};
  }

  if (command.type === "COMPLETE_RUN") {
    assert(!currentState.controlIntent,"Cannot complete a held run.");
    exactObject(command, ["type", "result"], ["type", "result"], "command");
    assert(currentState.status === "RUNNING", `Cannot complete run from ${currentState.status}.`);
    const finalVerificationEnabled=currentState.settingsSnapshot.finalVerificationEnabled??currentState.settingsSnapshot.enabledChecks.length>0;
    assert(finalVerificationEnabled?currentState.stage==="FINAL_CHECKS":currentState.stage==="EXECUTION", `Cannot complete run from stage ${currentState.stage}.`);
    assert(currentState.activeWorkItemIds.length === 0 && !pendingWork(currentState) && !currentState.mutationLease, "COMPLETE_RUN requires no pending or active work.");
    assert(!currentState.userAcceptance?.items?.some(item=>item.status==="PENDING"),"COMPLETE_RUN requires resolved user acceptance.");
    if(finalVerificationEnabled)assert(acceptedFinalChecks(currentState), "COMPLETE_RUN requires one accepted no-change final sweep.");
    const transition = makeTransition(currentState, state => { state.stage = "COMPLETE"; state.status = "COMPLETED"; state.result = clone(command.result); }, commandEvent("RUN_COMPLETED", "COMPLETE_RUN", "RUN_COMPLETED", fromStage, "COMPLETE"), context);
    return {transitions: [transition], state: transition.state, transition: "RUN_COMPLETED"};
  }

  throw lifecycleError(`Unsupported project command ${JSON.stringify(command.type)}.`);
}

function resolveIssueIds(state, issueIds, at) {
  const ids=new Set(issueIds||[]);if(!ids.size)return;
  for(const issueId of ids)if(state.issues[issueId]){state.issues[issueId].status="RESOLVED";state.issues[issueId].updatedAt=at;}
  for(const work of Object.values(state.workItems))work.currentIssueIds=(work.currentIssueIds||[]).filter(issueId=>!ids.has(issueId));
}

function resolveOpenIssuesByCause(state,cause,at){
  resolveIssueIds(state,Object.values(state.issues).filter(issue=>issue.status==="OPEN"&&issue.causeLevel===cause).map(issue=>issue.issueId),at);
}

function resolveIssues(state, item, at) {
  const dependencies=item.dependsOn.map(id=>state.workItems[id]).filter(Boolean),ids=new Set([...(item.currentIssueIds||[]),...dependencies.flatMap(owner=>owner.currentIssueIds||[])]);
  resolveIssueIds(state,ids,at);
}

function finalCriterionKey(targetRef) {
  const match = /^candidate:\d+:(.+)$/u.exec(String(targetRef || ""));
  return match ? match[1] : null;
}

function resolveSupersededFinalIssues(state, item, at) {
  const check = finalCheckType(item);
  const criterionKey = finalCriterionKey(item.targetRef);
  if (!check || !criterionKey) return;
  for (const issue of Object.values(state.issues)) {
    if (issue.status !== "OPEN" || finalCriterionKey(issue.criterionRef) !== criterionKey) continue;
    const source = state.workItems[issue.sourceWorkItemId];
    if (finalCheckType(source) !== check) continue;
    issue.status = "RESOLVED";
    issue.updatedAt = at;
  }
}

function resolveSupersededVerificationIssues(state,item,at){
  if(item.role!=="documentChecker"||state.stage!=="VERIFICATION_PLAN_CHECKS")return;
  for(const issue of Object.values(state.issues)){
    if(issue.status!=="OPEN"||issue.causeLevel!=="CANDIDATE")continue;
    const source=state.workItems[issue.sourceWorkItemId],key=String(source?.contextKey||"");
    if(source?.role!=="documentChecker"||(!key.includes(":verification-plan:")&&!key.includes(":VERIFICATION_PLAN_CHECKS:")))continue;
    issue.status="RESOLVED";issue.updatedAt=at;
  }
}

function planDocumentKey(targetRef) {
  const target=String(targetRef||"");
  if(/#plan-map$/u.test(target))return "PLAN.json";
  const match=/#plan-group=([^#]+)$/u.exec(target);
  if(!match)return null;
  try{return decodeURIComponent(match[1]);}catch(_){return match[1];}
}

function planWholeOwners(state, checker) {
  const dependencyIds=new Set(checker.dependsOn||[]),entries=[],base=checker.targetRef.split("#")[0];
  for(const candidate of Object.values(state.workItems)){
    if(candidate.kind!=="THINK"||candidate.role!=="thinker"||!candidate.targetRef.startsWith(`${base}#`))continue;
    const key=planDocumentKey(candidate.targetRef);if(!key)continue;
    const ownCheck=Object.values(state.workItems).find(work=>work.kind==="CHECK"&&work.role==="documentChecker"&&work.targetRef===candidate.targetRef&&work.workItemId!==checker.workItemId&&work.dependsOn?.includes(candidate.workItemId));
    if(!dependencyIds.has(candidate.workItemId)&&!dependencyIds.has(ownCheck?.workItemId))continue;
    entries.push({author:candidate,checker:ownCheck||null,key});
  }
  return entries;
}

function planWholeIssueAssignments(state, checker, issueIds) {
  const entries=planWholeOwners(state,checker);assert(entries.length>0,`PLAN whole CHECK WorkItem ${checker.workItemId} has no document owners.`);
  const assignments=new Map(entries.map(entry=>[entry.author.workItemId,[]]));
  for(const issueId of issueIds){
    const issue=state.issues[issueId],haystack=`${issue?.problem||""}\n${issue?.expected||""}\n${issue?.evidenceRef||""}`;
    let matched=entries.filter(entry=>entry.key==="PLAN.json"?/\bPLAN\.json\b|\bmap entry\b|\bplan map\b|\bкарт(?:а|ы) плана\b/iu.test(haystack):haystack.includes(entry.key));
    if(!matched.length)matched=entries;
    for(const entry of matched)assignments.get(entry.author.workItemId).push(issueId);
  }
  return {entries,assignments};
}

function reduceProjectRoleResult(currentState, input, rawContext) {
  const context = reducerContext(rawContext);
  validateProjectRunState(currentState);
  exactObject(input, ["workItemId", "generation", "result"], ["workItemId", "generation", "result", "rawResultRef", "payloadRef", "receiptRefs", "candidateRef", "questionContext", "noChangeObserved", "fileState"], "roleResult");
  assert(input.generation === currentState.generation, `Stale role result generation ${input.generation}; current generation is ${currentState.generation}.`, "PROJECT_LIFECYCLE_STALE_RESULT");
  assert(!["STOPPED", "COMPLETED"].includes(currentState.status), `Cannot apply a role result while run is ${currentState.status}.`);
  const item = currentState.workItems[input.workItemId];
  assert(item, `Unknown WorkItem ${input.workItemId}.`);
  assert(item.state === "RUNNING" && currentState.activeWorkItemIds.includes(item.workItemId), `WorkItem ${item.workItemId} is not the active RUNNING operation.`);
  validateDispatch(currentState, item, context.dispatch);
  validateRoleResult(item, input.result);
  assert(input.rawResultRef || input.payloadRef, "Role result requires rawResultRef or payloadRef.");
  const receiptRefs = input.receiptRefs || [];
  stringArray(receiptRefs, "roleResult.receiptRefs");
  const mutatingExecuteComplete = input.result.status === "complete" && item.kind === "EXECUTE" && item.mutating;
  if(input.fileState!==undefined)assert(["EMPTY","CHANGED","UNCHANGED"].includes(input.fileState),"fileState is invalid.");
  if(input.candidateRef!==undefined){
    assert((mutatingExecuteComplete||item.kind==="FIX"&&["clean","fixed","revise"].includes(input.result.status))&&plainObject(input.candidateRef),"candidateRef requires a completed writing role.");
    const currentCandidateRevision = currentState.candidateRef?.revision ?? currentState.baselineRef.revision;
    assert(Number.isSafeInteger(input.candidateRef.revision) && input.candidateRef.revision > currentCandidateRevision,"A new candidate must have a newer revision.");
  }else if(mutatingExecuteComplete&&!currentState.candidateRef)assert(false,"First executor result requires a candidate reference, even when files are unchanged.");
  if (input.result.status === "ask") {
    exactObject(input.questionContext, ["channel", "chatEntryRef", "revision"], ["channel", "chatEntryRef", "revision"], "roleResult.questionContext");
    nonEmpty(input.questionContext.channel, "roleResult.questionContext.channel");
    nonEmpty(input.questionContext.chatEntryRef, "roleResult.questionContext.chatEntryRef");
    assert(Number.isSafeInteger(input.questionContext.revision) && input.questionContext.revision > 0, "roleResult.questionContext.revision must be positive.");
  } else assert(input.questionContext === undefined, "questionContext is only accepted for ask.");

  const transitions = [];
  let state = currentState;
  const resultPayload = {
    dispatchEventId: context.dispatch.eventId,
    invokeKey: context.dispatch.payload.invokeKey,
    attemptNo: item.attemptNo,
    outcome: input.result.status
  };
  if (input.result.summary) resultPayload.summary = input.result.summary;
  if (input.result.reason) resultPayload.reason = input.result.reason;
  if (input.rawResultRef) resultPayload.rawResultRef = input.rawResultRef;
  if (input.fileState) resultPayload.fileState = input.fileState;
  if(!rawContext.resultAlreadyReceived){
    const received = makeTransition(state, () => {}, {type: "RESULT_RECEIVED", workItemId: item.workItemId, payload: resultPayload, payloadRef: input.payloadRef}, context);
    transitions.push(received);
    state = received.state;
  }

  if (receiptRefs.length && !rawContext.receiptsAlreadyCaptured) {
    const captured = makeTransition(state, () => {}, {
      type: "RECEIPTS_CAPTURED", workItemId: item.workItemId,
      payload: {dispatchEventId: context.dispatch.eventId, invokeKey: context.dispatch.payload.invokeKey, attemptNo: item.attemptNo, receiptRefs}
    }, context);
    transitions.push(captured);
    state = captured.state;
  }

  const status = input.result.status;
  const fromStage = state.stage;
  let transitionName = "WORK_DONE";
  let finalEventType = "WORK_DONE";
  const finalPayload = {outcome: status, fromStage};
  if (input.result.summary) finalPayload.summary = input.result.summary;
  if (input.result.reason) finalPayload.reason = input.result.reason;
  if (input.result.evidence?.length) finalPayload.evidenceRef = input.result.evidence[0];
  else if(input.rawResultRef)finalPayload.evidenceRef=input.rawResultRef;
  if (receiptRefs.length) finalPayload.receiptRefs = receiptRefs;

  const applied = makeTransition(state, next => {
    const nextItem = next.workItems[item.workItemId];
    if(next.activeIncident?.status==="RECONCILING")next.activeIncident.status="RESOLVED";
    if(status==="continue"){
      nextItem.state="QUEUED";nextItem.updatedAt=context.at;removeActive(next,nextItem.workItemId);
      transitionName="WORK_CONTINUE";finalEventType="WORK_CONTINUE";return;
    }
    if(input.candidateRef){
      next.candidateRef=clone(input.candidateRef);
      if(next.userAcceptance){next.userAcceptance.candidateRevision=input.candidateRef.revision;delete next.userAcceptance.activeAcceptanceId;for(const acceptance of next.userAcceptance.items){acceptance.status="PENDING";acceptance.updatedAt=context.at;}}
      for(const dependent of Object.values(next.workItems))if(dependent.role==="stepVerifier"&&dependent.dependsOn.includes(nextItem.workItemId)&&!["DONE","CANCELLED"].includes(dependent.state))dependent.pinned.candidateRevision=input.candidateRef.revision;
      for(const [name,verdict] of Object.entries(next.finalChecks)){
        if(name===finalCheckType(nextItem))continue;
        verdict.status="STALE";verdict.updatedAt=context.at;
        for(const scoped of verdict.itemResults||[])scoped.status="STALE";
      }
      const ownCheck=finalCheckType(nextItem);
      if(ownCheck&&next.finalChecks[ownCheck]){nextItem.pinned.candidateRevision=input.candidateRef.revision;next.finalChecks[ownCheck].candidateRevision=input.candidateRef.revision;}
    }
    if (status === "blocked") {
      if(nextItem.specificationContext){nextItem.state="DONE";nextItem.updatedAt=context.at;removeActive(next,nextItem.workItemId);cancelDependentWork(next,nextItem.workItemId,context.at);next.status="NEEDS_ATTENTION";transitionName="SPECIFICATION_NEEDS_ATTENTION";finalEventType="RUN_WAITING";finalPayload.waitReason="BLOCKED";return;}
      const semanticBlocker=["EXECUTION","VERIFICATION_PLAN_CHECKS","FINAL_CHECKS"].includes(next.stage)&&nextItem.role!=="thinker";
      if(semanticBlocker){
        const issueId=context.createId("issue"),evidenceRef=input.result.evidence?.[0]||input.rawResultRef||input.payloadRef;
        next.issues[issueId]={issueId,taskId:next.taskId,runId:next.runId,sourceWorkItemId:nextItem.workItemId,criterionRef:nextItem.targetRef,problem:input.result.reason,expected:"Мыслитель должен разрешить отсутствуюющее смысловое решение по канону или задать один адресный вопрос пользователю.",evidenceRef,scope:nextItem.targetRef,severity:"MEDIUM",causeLevel:"CANDIDATE",status:"OPEN",...(next.candidateRef?{candidateRevision:next.candidateRef.revision}:{}),createdAt:context.at,updatedAt:context.at};
        for(const other of Object.values(next.workItems)){if(other.workItemId===nextItem.workItemId||TERMINAL_WORK_STATES.has(other.state))continue;other.state="CANCELLED";delete other.waitReason;other.updatedAt=context.at;removeActive(next,other.workItemId);}
        nextItem.state="DONE";delete nextItem.waitReason;nextItem.currentIssueIds=[issueId];nextItem.updatedAt=context.at;removeActive(next,nextItem.workItemId);
        for(const verdict of Object.values(next.finalChecks)){verdict.status="STALE";verdict.updatedAt=context.at;}
        next.generation+=1;const thinkerId=context.createId("work");next.workItems[thinkerId]={workItemId:thinkerId,kind:"THINK",role:"thinker",targetRef:nextItem.targetRef,objective:`Разрешить смысловой блокер из ${fromStage}: ${input.result.reason}`,expectedOutcome:"Новая принятая ревизия TECH фиксирует решение; если из канона оно не следует, Мыслитель задаёт один вопрос.",dependsOn:[],resourceKeys:[],mutating:false,contextKey:`${next.runId}:final-revise:BLOCKED:${next.generation}`,pinned:{transferRevision:next.transferRevision,documentRevision:nextItem.pinned.documentRevision,baselineRevision:next.baselineRef.revision},grantRef:"project-grants/thinker.documents-write.v1",currentIssueIds:[issueId],state:"QUEUED",attemptNo:0,createdAt:context.at,updatedAt:context.at};
        next.stage="TECH";next.status="RUNNING";transitionName="SEMANTIC_BLOCKER_TO_THINKER";finalEventType="WORK_REVISE";finalPayload.issueIds=[issueId];return;
      }
      nextItem.state = "WAITING";
      nextItem.waitReason = "BLOCKED";
      nextItem.updatedAt = context.at;
      removeActive(next, item.workItemId);
      next.status = "WAITING";
      transitionName = "RUN_WAITING_BLOCKED";
      finalEventType = "RUN_WAITING";
      finalPayload.waitReason = "BLOCKED";
      return;
    }
    if (status === "ask") {
      const questionId = context.createId("question");
      nextItem.state = "WAITING";
      nextItem.waitReason = "USER";
      nextItem.updatedAt = context.at;
      removeActive(next, item.workItemId);
      next.status = "WAITING";
      next.pendingQuestion = {questionId, ...clone(input.questionContext), question:clone(input.result.question)};
      transitionName = "RUN_WAITING_USER";
      finalEventType = "RUN_WAITING";
      finalPayload.waitReason = "USER";
      finalPayload.questionId = questionId;
      return;
    }
    if (status === "revise") {
      // A new checker verdict supersedes its previous concrete findings. Keep
      // the audit trail, but do not leave obsolete OPEN issues detached from
      // the WorkItem after assigning the new findings.
      resolveIssueIds(next,nextItem.currentIssueIds||[],context.at);
      const issueIds = input.result.issues.map(issue => {
        const issueId = context.createId("issue");
        next.issues[issueId] = {
          issueId, taskId: next.taskId, runId: next.runId, sourceWorkItemId: nextItem.workItemId,
          criterionRef: nextItem.targetRef, problem: issue.problem, expected: issue.expected,
          evidenceRef: issue.evidence, ...(issue.scope !== undefined ? {scope: issue.scope} : {}),
          severity: "MEDIUM", causeLevel: causeLevel(next.stage), status: "OPEN",
          ...(next.candidateRef ? {candidateRevision: next.candidateRef.revision} : {}), createdAt: context.at, updatedAt: context.at
        };
        return issueId;
      });
      const check = finalCheckType(nextItem),verificationPlanFailure=next.stage==="VERIFICATION_PLAN_CHECKS"&&nextItem.role==="documentChecker";
      // A local checker may find an error in its immutable instructions rather
      // than in the product. Use its existing exact scope, never prose matching,
      // to return that error to the native document owner at a safe boundary.
      const canonRefs=[next.documentRefs.techManifest,next.documentRefs.planManifest,...(nextItem.specificationContext?.purpose==="RESULT_CHECK"?nextItem.specificationContext.inputRefs:[])].filter(Boolean);
      const localCanonFailure=next.route==="PROJECT"&&next.stage==="EXECUTION"&&next.settingsSnapshot.usePlan&&nextItem.kind==="CHECK"&&nextItem.role==="stepVerifier"&&!nextItem.mutating&&!next.mutationLease
        &&!inFlightWork(next).some(work=>work.workItemId!==nextItem.workItemId)
        &&input.result.issues.every(issue=>typeof issue.scope==="string"&&canonRefs.some(ref=>issue.scope===ref||issue.scope.startsWith(`${ref}#`)));
      if (check||verificationPlanFailure||localCanonFailure) {
        next.generation += 1;
        for(const other of Object.values(next.workItems)){
          if(other.workItemId===nextItem.workItemId||(!finalCheckType(other)&&!(localCanonFailure&&["executor","stepVerifier"].includes(other.role)))||TERMINAL_WORK_STATES.has(other.state))continue;
          other.state="CANCELLED";other.updatedAt=context.at;removeActive(next,other.workItemId);
          const otherCheck=finalCheckType(other);if(next.finalChecks[otherCheck]){setFinalCheckItem(next.finalChecks[otherCheck],other,"STALE",context.at);next.finalChecks[otherCheck].status="STALE";next.finalChecks[otherCheck].updatedAt=context.at;}
        }
        nextItem.state = "DONE";
        nextItem.currentIssueIds = issueIds;
        nextItem.updatedAt = context.at;
        removeActive(next, nextItem.workItemId);
        if(check){
          setFinalCheckItem(next.finalChecks[check],nextItem,"REVISE",context.at,input.result.issues[0]?.evidence);
          next.finalChecks[check].status = "REVISE";
          next.finalChecks[check].updatedAt = context.at;
        }else{
          for(const verdict of Object.values(next.finalChecks)){verdict.status="STALE";verdict.updatedAt=context.at;}
        }
        if(next.route==="DIRECT"){
          // Keep the accepted direct order and exact failed candidate intact.
          // A read-only audit cannot invent a PROJECT/TECH correction route;
          // a FIX returning revise has likewise not confirmed a correction.
          next.status="NEEDS_ATTENTION";
          transitionName="DIRECT_FINAL_CHECK_NEEDS_ATTENTION";
          finalEventType="WORK_REVISE";finalPayload.issueIds=issueIds;return;
        }
        const thinkerId = context.createId("work");
        next.workItems[thinkerId] = {
          workItemId: thinkerId, kind: "THINK", role: "thinker", targetRef: verificationPlanFailure||localCanonFailure?`${next.documentRefs.taskSnapshot}#tech`:nextItem.targetRef,
          objective: localCanonFailure?"Исправить адресованные ошибки принятого TECH/PLAN/SPEC через обычную подготовку документов. Локальное завершение шага не может требовать итоговые проверки, запускаемые после него; обязательные POST сохранить после исполнения. Не переделывать принятый продукт без подтверждённого дефекта.":verificationPlanFailure?"Разобрать замечания выполнения VERIFICATION_PLAN и подготовить исправленный TECH.":`Разобрать замечания финальной проверки ${check} и подготовить исправленный TECH.`,
          expectedOutcome: "Причина дефекта отражена в TECH; исправление готово к отдельному исполнению и повторной проверке.",
          dependsOn: [], resourceKeys: [], mutating: false,
          contextKey: `${next.runId}:final-revise:${localCanonFailure?"LOCAL_CANON":verificationPlanFailure?"VERIFICATION_PLAN":check}:${localCanonFailure||verificationPlanFailure?next.generation:next.finalChecks[check].sweep}`,
          pinned: {transferRevision:next.transferRevision,documentRevision:nextItem.pinned.documentRevision,baselineRevision:next.baselineRef.revision},
          grantRef: "project-grants/thinker.documents-write.v1", currentIssueIds: issueIds,
          state: "QUEUED", attemptNo: 0, createdAt: context.at, updatedAt: context.at
        };
        next.stage = "TECH";
        transitionName = localCanonFailure?"LOCAL_CANON_REVISE_THINKER":verificationPlanFailure?"VERIFICATION_PLAN_REVISE_THINKER":"FINAL_CHECK_REVISE_THINKER";
        finalEventType = "WORK_REVISE";
        finalPayload.issueIds = issueIds;
        return;
      }
      if(next.stage==="PLAN"&&/#plan-whole$/u.test(nextItem.targetRef||"")){
        const {entries,assignments}=planWholeIssueAssignments(next,nextItem,issueIds),dependencies=[];
        for(const entry of entries){
          const assigned=assignments.get(entry.author.workItemId)||[];
          if(assigned.length){
            entry.author.state="REVISING";entry.author.currentIssueIds=assigned;entry.author.updatedAt=context.at;addActive(next,entry.author.workItemId);
            if(entry.checker){entry.checker.state="QUEUED";entry.checker.currentIssueIds=assigned;delete entry.checker.waitReason;entry.checker.updatedAt=context.at;removeActive(next,entry.checker.workItemId);}
          }
          dependencies.push(entry.checker?.workItemId||entry.author.workItemId);
        }
        // The whole-package verdict can change PLAN.json itself.  In that case
        // the corrected map may declare a group that did not exist when this
        // checker was queued, so its persisted dependency list is no longer a
        // complete description of the package.  Retire this review round and
        // let ProjectWorkPlanner rebuild the ordered group gates from the
        // current map after the assigned document corrections pass.  Reusing
        // this WorkItem would let it race ahead of a newly declared group and
        // repeat the same missing-file verdict forever.
        nextItem.state="CANCELLED";nextItem.currentIssueIds=issueIds;nextItem.dependsOn=[...new Set(dependencies)];nextItem.updatedAt=context.at;removeActive(next,nextItem.workItemId);
        transitionName="PLAN_WHOLE_REVISE_OWNERS";finalEventType="WORK_REVISE";finalPayload.issueIds=issueIds;
        return;
      }
      const owner = nextItem.dependsOn.map(id => next.workItems[id]).reverse().find(candidate => candidate && candidate.kind !== "CHECK" && candidate.kind !== "FIX");
      assert(owner, `CHECK WorkItem ${nextItem.workItemId} has no revision owner dependency.`);
      owner.state = "REVISING";
      owner.currentIssueIds = issueIds;
      owner.updatedAt = context.at;
      if(next.stage==="PLAN"&&nextItem.role==="stepVerifier"){
        const coverage=Object.values(next.workItems).find(candidate=>candidate.kind==="CHECK"&&candidate.role==="documentChecker"&&candidate.targetRef===nextItem.targetRef);
        if(coverage){coverage.state="QUEUED";coverage.currentIssueIds=[];delete coverage.waitReason;coverage.updatedAt=context.at;removeActive(next,coverage.workItemId);}
      }
      nextItem.state = "QUEUED";
      nextItem.currentIssueIds = issueIds;
      nextItem.updatedAt = context.at;
      removeActive(next, nextItem.workItemId);
      addActive(next, owner.workItemId);
      transitionName = "CHECK_REVISE_OWNER";
      finalEventType = "WORK_REVISE";
      finalPayload.issueIds = issueIds;
      return;
    }

    nextItem.state = "DONE";
    nextItem.updatedAt = context.at;
    delete nextItem.waitReason;
    removeActive(next, nextItem.workItemId);
    if(nextItem.role==="executor"&&next.candidateRef){
      for(const dependent of Object.values(next.workItems))if(dependent.role==="stepVerifier"&&dependent.dependsOn.includes(nextItem.workItemId)&&!["DONE","CANCELLED"].includes(dependent.state))dependent.pinned.candidateRevision=next.candidateRef.revision;
    }
    if (status === "pass" || status === "clean") {
      resolveIssues(next, nextItem, context.at);
      resolveSupersededFinalIssues(next, nextItem, context.at);
      resolveSupersededVerificationIssues(next,nextItem,context.at);
    }
    const check = finalCheckType(nextItem);
    if(check&&next.finalChecks[check]){setFinalCheckItem(next.finalChecks[check],nextItem,status==="pass"?"PASS":status==="clean"?"CLEAN":"FIXED",context.at,input.result.evidence[0]);refreshFinalCheckAggregate(next,check,context.at);}
    if (status === "fixed") {
      if(check)next.finalChecks[check].status="FIXED";
      if (check && next.finalChecks[check].sweep >= next.settingsSnapshot.maxCheckSweeps+(next.extraCheckSweeps||0)) {
        next.status = "NEEDS_ATTENTION";
        next.activeIncident = {
          incidentId: context.createId("incident"),
          kind: "FINAL_CHECK_SWEEP_LIMIT",
          evidenceRef: input.result.evidence[0],
          status: "OPEN",
          createdAt: context.at
        };
        transitionName = "FINAL_CHECK_SWEEP_LIMIT";
        return;
      }
      transitionName = "CANDIDATE_CHANGED_RECHECK";
      return;
    }
    transitionName = advanceStage(next);
  }, {type: finalEventType, workItemId: item.workItemId, payload: finalPayload}, context);
  applied.event.type = finalEventType;
  applied.event.payload.transition = transitionName;
  applied.event.payload.toStage = applied.state.stage;
  validateRunEvent(applied.event);
  transitions.push(applied);
  return {transitions, state: applied.state, transition: transitionName, workItemId: item.workItemId};
}

module.exports = {
  RESULT_VERSIONS,
  reduceProjectCommand,
  reduceProjectRoleResult
};
