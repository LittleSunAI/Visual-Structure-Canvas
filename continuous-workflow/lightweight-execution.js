"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const {FINAL_CHECK_IDS} = require("./workflow-settings");

const FLOW_VERSION = 1;
const FLOW_OWNER = "lightweight-dispatcher";
const TASK_STATES = Object.freeze(["idle", "running", "paused", "completed", "failed"]);
const PLAN_STATES = Object.freeze(["skipped", "drafting", "reviewing", "revising", "accepted"]);
const STEP_STATES = Object.freeze(["pending", "working", "checking", "revising", "accepted"]);
const AUDIT_STATES = Object.freeze(["pending", "running", "pass", "revise", "stale"]);
const DEFECT_STATES = Object.freeze(["open", "in_repair", "resolved"]);

const OPERATIONS = Object.freeze({
  ANALYSIS: "analysis",
  PLAN_AUTHOR: "plan-author",
  PLAN_REVIEWER: "plan-reviewer",
  STEP_EXECUTOR: "step-executor",
  STEP_VERIFIER: "step-verifier",
  FINAL_AUDITOR: "final-auditor",
  REPAIR_PLANNER: "repair-planner",
  REPAIR_PLAN_REVIEWER: "repair-plan-reviewer",
  REPAIR_EXECUTOR: "repair-executor",
  REPAIR_VERIFIER: "repair-verifier",
  COMPLETE: "complete"
});

const AUTHOR_OPERATIONS = new Set([
  OPERATIONS.ANALYSIS,
  OPERATIONS.PLAN_AUTHOR,
  OPERATIONS.STEP_EXECUTOR,
  OPERATIONS.REPAIR_PLANNER,
  OPERATIONS.REPAIR_EXECUTOR
]);
const REVIEW_OPERATIONS = new Set([
  OPERATIONS.PLAN_REVIEWER,
  OPERATIONS.STEP_VERIFIER,
  OPERATIONS.FINAL_AUDITOR,
  OPERATIONS.REPAIR_PLAN_REVIEWER,
  OPERATIONS.REPAIR_VERIFIER
]);
const SCOPE_KINDS = new Set(["file", "symbol", "url", "test", "behavior", "api", "ui", "project"]);

function clone(value) { return value == null ? value : JSON.parse(JSON.stringify(value)); }
function now() { return new Date().toISOString(); }
function id(prefix) { return `${prefix}-${crypto.randomUUID()}`; }
function fail(message, code = "LIGHTWEIGHT_PROTOCOL_ERROR") { throw Object.assign(new Error(message), {code}); }
function assert(condition, message, code) { if (!condition) fail(message, code); }

function normalizeAuditorIds(values = []) {
  const selected = [...new Set((values || []).map(value => String(value || "").trim().toLowerCase()).filter(Boolean))];
  if (!selected.includes("functional")) selected.push("functional");
  const preferred = FINAL_CHECK_IDS.filter(value => value !== "functional");
  return [...preferred.filter(value => selected.includes(value)), ...selected.filter(value => value !== "functional" && !preferred.includes(value)), "functional"];
}

function verificationAuditUnits(checks,mode){
  const source=Array.isArray(checks)?checks:[];
  if(!source.length)return [];
  if(mode!=="items")return [{auditId:"verification-plan-whole",status:"pending",candidateVersion:null,issues:[],kind:"verification-whole",checks:clone(source)}];
  return source.map((check,index)=>({auditId:`verification-item-${Number(check.number)||index+1}`,status:"pending",candidateVersion:null,issues:[],kind:"verification-item",check:clone(check)}));
}

function configureVerificationAudits(flow,checks){
  const selected=flow.visualVerificationMode==="off"?(checks||[]).filter(check=>check?.requires_visual_evidence!==true):(checks||[]);
  flow.verificationChecks=clone(selected);
  const base=(flow.audits||[]).filter(audit=>!String(audit.kind||"").startsWith("verification-"));
  flow.audits=[...base.filter(audit=>audit.auditId!=="functional"),...verificationAuditUnits(selected,flow.finalVerificationMode),...base.filter(audit=>audit.auditId==="functional")];
}

function directionAudit(auditId){
  return {auditId,status:"pending",candidateVersion:null,issues:[],kind:"direction"};
}

function expandLegacyWholeFinalAudit(flow){
  const currentAuditId=flow.current?.kind===OPERATIONS.FINAL_AUDITOR?flow.current.auditId:null;
  const replacement=[];
  let changed=false;
  for(const audit of flow.audits||[]){
    const safeToExpand=audit.kind==="whole-final"&&audit.status==="pending"&&currentAuditId!==audit.auditId&&!(flow.fixCycles||[]).some(cycle=>cycle.auditId===audit.auditId);
    if(!safeToExpand){replacement.push(audit);continue;}
    replacement.push(...normalizeAuditorIds(audit.directions||[]).map(directionAudit));
    changed=true;
  }
  if(changed)flow.audits=replacement;
  return flow;
}

function operation(kind, input = {}) {
  return {
    operationId: input.operationId || id("op"),
    kind,
    role: input.role || roleForOperation(kind),
    contextKey: input.contextKey || contextKeyFor(kind, input),
    stepId: input.stepId || null,
    auditId: input.auditId || null,
    fixCycleId: input.fixCycleId || null,
    analysisPass: Number.isInteger(input.analysisPass) ? input.analysisPass : null,
    planningStage: input.planningStage || null,
    groupNumber: Number.isInteger(input.groupNumber) ? input.groupNumber : null,
    attempt: Math.max(1, Number(input.attempt) || 1),
    status: "pending",
    createdAt: input.createdAt || now(),
    updatedAt: input.updatedAt || now()
  };
}

function roleForOperation(kind) {
  return ({
    [OPERATIONS.ANALYSIS]: "analyst",
    [OPERATIONS.PLAN_AUTHOR]: "plan-author",
    [OPERATIONS.PLAN_REVIEWER]: "plan-reviewer",
    [OPERATIONS.STEP_EXECUTOR]: "step-executor",
    [OPERATIONS.STEP_VERIFIER]: "step-verifier",
    [OPERATIONS.FINAL_AUDITOR]: "final-auditor",
    [OPERATIONS.REPAIR_PLANNER]: "repair-planner",
    [OPERATIONS.REPAIR_PLAN_REVIEWER]: "repair-plan-reviewer",
    [OPERATIONS.REPAIR_EXECUTOR]: "repair-executor",
    [OPERATIONS.REPAIR_VERIFIER]: "repair-verifier",
    [OPERATIONS.COMPLETE]: "dispatcher"
  })[kind] || "dispatcher";
}

function contextKeyFor(kind, input = {}) {
  if (kind === OPERATIONS.PLAN_AUTHOR) return "light:plan-author";
  if (kind === OPERATIONS.PLAN_REVIEWER) return "light:plan-reviewer";
  if (kind === OPERATIONS.ANALYSIS) return `light:analysis:${Number(input.analysisPass || 1)}`;
  if (kind === OPERATIONS.STEP_EXECUTOR) return `light:step-executor:${input.stepId}`;
  if (kind === OPERATIONS.STEP_VERIFIER) return `light:step-verifier:${input.stepId}`;
  if (kind === OPERATIONS.FINAL_AUDITOR) return `light:final-auditor:${input.auditId}:candidate-${Math.max(0,Number(input.candidateVersion)||0)}`;
  if (kind === OPERATIONS.REPAIR_PLANNER) return `light:repair-planner:${input.fixCycleId}`;
  if (kind === OPERATIONS.REPAIR_PLAN_REVIEWER) return `light:repair-plan-reviewer:${input.fixCycleId}`;
  if (kind === OPERATIONS.REPAIR_EXECUTOR) return `light:repair-executor:${input.fixCycleId}:${input.stepId}`;
  if (kind === OPERATIONS.REPAIR_VERIFIER) return `light:repair-verifier:${input.fixCycleId}:${input.stepId}`;
  return "light:complete";
}

function createFlow({ auditorIds = ["functional"], implementationMode = "steps", stepCheckEnabled = true,usePlan=true,planSource="generated",acceptedSteps=null,planBinding=null,useVerificationPlan=false,verificationChecks=null,maxCorrectionCycles=3,finalVerificationMode="whole",visualVerificationMode="off",createdAt = now()} = {}) {
  const planEnabled=Boolean(usePlan),verificationPlanEnabled=planEnabled&&Boolean(useVerificationPlan);
  // Existing saved analysis operations remain readable; new tasks prepare the task within plan authoring.
  const hasAcceptedPlan=planEnabled&&Array.isArray(acceptedSteps)&&acceptedSteps.length>0;
  const directStep=!planEnabled?{stepId:"direct-implementation",index:0,title:"Прямое выполнение поручения",text:"Выполнить поручение и использовать приложенные материалы без создания плана внедрения.",dependencies:[],status:"pending",reviseDefectIds:[],coveredDefectIds:[]}:null;
  const initialPlanSteps=hasAcceptedPlan?normalizedSteps(acceptedSteps):[];
  const executionSteps=hasAcceptedPlan?(implementationMode==="whole"?[{stepId:"whole-implementation",index:0,title:"Выполнение полного принятого плана",text:initialPlanSteps.map(step=>step.text).join("\n\n"),dependencies:[],status:"pending",reviseDefectIds:[],coveredDefectIds:[]}]:initialPlanSteps):directStep?[directStep]:[];
  const needsPlanning=Boolean(planEnabled&&!hasAcceptedPlan);
  const initialPlanningStage=planEnabled&&!hasAcceptedPlan?"map":null;
  const firstKind=needsPlanning?OPERATIONS.PLAN_AUTHOR:OPERATIONS.STEP_EXECUTOR;
  if(executionSteps.length&&firstKind===OPERATIONS.STEP_EXECUTOR)executionSteps[0].status="working";
  const flow = {
    version: FLOW_VERSION,
    owner: FLOW_OWNER,
    taskState: "idle",
    implementationMode: !planEnabled||implementationMode === "whole" ? "whole" : "steps",
    stepCheckEnabled: Boolean(planEnabled&&implementationMode==="steps"&&stepCheckEnabled!==false),
    usePlan:planEnabled,planSource:planEnabled?(planSource==="attached"?"attached":"generated"):"none",planBinding:clone(planBinding),useVerificationPlan:verificationPlanEnabled,verificationChecks:clone(verificationPlanEnabled?verificationChecks||[]:[]),
    maxCorrectionCycles:Math.min(10,Math.max(1,Number(maxCorrectionCycles)||3)),finalVerificationMode:finalVerificationMode==="items"?"items":"whole",visualVerificationMode:["off","when_applicable","required"].includes(visualVerificationMode)?visualVerificationMode:"off",
    analysis: {required:false, status:"skipped", currentPass:0, totalPasses:0, passes:[], summary:null},
    plan: {status:!needsPlanning?(!planEnabled?"skipped":"accepted"):"drafting",stage:initialPlanningStage,groups:[],currentGroupIndex:0,acceptedRevision:hasAcceptedPlan?0:null,reviewIssues:[],reviewAttempts:{}},
    steps: executionSteps,
    audits: normalizeAuditorIds(auditorIds).map(directionAudit),
    defects: [],
    fixCycles: [],
    candidateVersion: 0,
    candidateRootHash: null,
    current: operation(firstKind, firstKind===OPERATIONS.STEP_EXECUTOR?{stepId:executionSteps[0].stepId}:{planningStage:initialPlanningStage}),
    pause: null,
    failure: null,
    noProgress: {},
    contextResets: {},
    createdAt,
    updatedAt: createdAt
  };
  configureVerificationAudits(flow,verificationPlanEnabled?verificationChecks||[]:[]);
  return flow;
}

function validateIssue(issue, {projectRoot = null} = {}) {
  assert(issue && typeof issue === "object" && !Array.isArray(issue), "Issue must be an object.");
  if(typeof issue.artifact==="string"||typeof issue.requiredChange==="string"){
    for(const field of ["artifact","problem","evidence","requiredChange"])assert(typeof issue[field]==="string"&&issue[field].trim(),`Issue.${field} is required.`);
    const artifact=issue.artifact.trim(),looksLikeFile=/[\\/]|\.[A-Za-z0-9]{1,8}$/u.test(artifact);
    return {basis:"Назначенный проверяемый артефакт",problem:issue.problem.trim(),expected:issue.requiredChange.trim(),evidence:issue.evidence.trim(),scope:{kind:looksLikeFile?"file":"project",value:artifact},severity:"error"};
  }
  for (const field of ["basis", "problem", "expected", "evidence"]) assert(typeof issue[field] === "string" && issue[field].trim(), `Issue.${field} is required.`);
  assert(issue.scope && typeof issue.scope === "object" && !Array.isArray(issue.scope), "Issue.scope is required.");
  assert(SCOPE_KINDS.has(issue.scope.kind), "Issue.scope.kind is invalid.");
  assert(typeof issue.scope.value === "string" && issue.scope.value.trim(), "Issue.scope.value is required.");
  if (projectRoot && issue.scope.kind === "file") {
    const path = require("path");
    const root = path.resolve(projectRoot);
    const target = path.isAbsolute(issue.scope.value) ? path.resolve(issue.scope.value) : path.resolve(root, issue.scope.value);
    const relative = path.relative(root, target);
    assert(!(relative.startsWith("..") || path.isAbsolute(relative)), "Issue file scope escapes the project root.");
  }
  return {
    basis: issue.basis.trim(),
    problem: issue.problem.trim(),
    expected: issue.expected.trim(),
    evidence: issue.evidence.trim(),
    scope: {kind: issue.scope.kind, value: issue.scope.value.trim()},
    ...(issue.severity ? {severity: String(issue.severity)} : {})
  };
}

function validateAuthorResult(result) {
  assert(result && typeof result === "object" && !Array.isArray(result), "Author result must be an object.");
  const compact = typeof result.result === "string" ? result.result.trim() : "";
  const lower = compact.toLowerCase();
  const legacyStatus = typeof result.status === "string" ? result.status.trim().toLowerCase() : "";
  const completed = lower === "complete" || lower.startsWith("complete ") || lower.startsWith("complete:")
    || lower === "completed" || lower.startsWith("completed ") || lower.startsWith("completed:");
  const status = completed ? "completed" : lower.startsWith("blocked") ? "blocked" : legacyStatus;
  assert(["completed", "blocked"].includes(status), "Author result must be completed or blocked.");
  if (status === "blocked" && result.reason !== undefined) assert(typeof result.reason === "string", "Blocked author result reason must be a string.");
  if (status === "completed") {
    const compactSummary = compact.replace(/^completed?\s*(?:[:—–-]\s*)?/iu, "").trim();
    const legacySummary = typeof result.summary === "string" ? result.summary.trim() : "";
    return {status: "completed", summary: compactSummary || legacySummary || "completed"};
  }
  const compactReason = compact.replace(/^blocked\s*:?\s*/iu, "").trim();
  const legacyReason = typeof result.reason === "string" ? result.reason.trim() : "";
  return {status: "blocked", reason: compactReason || legacyReason || "Роль сообщила о критическом внешнем блокере."};
}

function normalizeEvidenceReference(value) {
  const text=String(value||"").trim(),markdown=text.match(/^\[[^\]]*\]\((.+)\)$/su);
  if(!markdown)return text;
  const target=markdown[1].trim();
  return target.startsWith("<")&&target.endsWith(">")?target.slice(1,-1).trim():target;
}

function validateReviewResult(result, options = {}) {
  assert(result && typeof result === "object" && !Array.isArray(result), "Review result must be an object.");
  assert(["pass", "revise", "blocked"].includes(result.verdict), "Review verdict must be pass, revise or blocked.");
  if (result.verdict === "blocked") {
    const reason=typeof result.reason==="string"&&result.reason.trim()?result.reason.trim():String(result.issues?.[0]?.problem||"").trim();
    assert(reason, "Blocked review requires reason.");
    return {verdict: "blocked", reason, issues: []};
  }
  const issues = Array.isArray(result.issues) ? result.issues.map(issue => validateIssue(issue, options)) : [];
  const evidence=Array.isArray(result.evidence)?result.evidence.map(item=>{assert(item&&typeof item==="object"&&!Array.isArray(item),"Review evidence must be an object.");assert(["visual","test","inspection","log","other"].includes(item.kind),"Review evidence kind is invalid.");assert(typeof item.reference==="string"&&item.reference.trim(),"Review evidence reference is required.");assert(typeof item.description==="string"&&item.description.trim(),"Review evidence description is required.");const reference=normalizeEvidenceReference(item.reference);if(item.kind==="visual"&&options.projectRoot){const evidencePath=path.isAbsolute(reference)?reference:path.resolve(options.projectRoot,reference);assert(fs.existsSync(evidencePath)&&fs.statSync(evidencePath).isFile(),`Visual evidence file does not exist: ${reference}.`);}return {kind:item.kind,reference,description:item.description.trim()};}):[];
  if (result.verdict === "revise") assert(issues.length > 0, "Revise requires at least one complete issue.");
  if (result.verdict === "pass") assert(issues.length === 0, "Pass cannot contain blocking issues.");
  const visualApplicability=["applicable","not_applicable","unknown"].includes(result.visualApplicability)?result.visualApplicability:null;
  if(options.visualVerificationMode==="required"&&options.finalAudit)assert(visualApplicability,"Final audit in required visual mode must declare visualApplicability.");
  if(result.verdict==="pass"&&options.visualVerificationMode==="required"&&visualApplicability==="unknown")assert(false,"Pass is not allowed while visual applicability is unknown in required mode.");
  if(result.verdict==="pass"&&(options.requireVisualEvidence||options.visualVerificationMode!=="off"&&visualApplicability==="applicable"))assert(evidence.some(item=>item.kind==="visual"),"Pass requires fresh visual evidence for this verification item.");
  return {verdict: result.verdict, issues,evidence,...(visualApplicability?{visualApplicability}:{})};
}

function defectSignature(issue) {
  return JSON.stringify([issue.basis, issue.problem, issue.expected, issue.scope?.kind, issue.scope?.value].map(value => String(value || "").trim().toLowerCase()));
}

function mergeDefects(flow, issues, origin) {
  const next = clone(flow.defects || []);
  const ids = [];
  for (const issue of issues) {
    const signature = defectSignature(issue);
    let defect = next.find(item => item.signature === signature && item.status !== "resolved");
    if (!defect) {
      defect = {defectId: id("DEF"), signature, status: "open", ...clone(issue), origin: clone(origin), createdAt: now(), updatedAt: now()};
      next.push(defect);
    } else defect.updatedAt = now();
    ids.push(defect.defectId);
  }
  return {defects: next, defectIds: ids};
}

function resolveDefects(defects, predicate) {
  return (defects || []).map(defect => predicate(defect) && defect.status !== "resolved" ? {...defect, status: "resolved", resolvedAt: now(), updatedAt: now()} : defect);
}

function normalizedSteps(steps, {repair = false} = {}) {
  const source = Array.isArray(steps) ? steps : [];
  assert(source.length > 0, repair ? "Accepted repair plan has no steps." : "Accepted plan has no steps.");
  const ids = new Set();
  const result = source.map((step, index) => {
    const stepId = String(step.stepId || step.id || "").trim();
    assert(stepId, "Every accepted step requires stepId.");
    assert(!ids.has(stepId), `Duplicate stepId: ${stepId}.`);
    ids.add(stepId);
    return {
      stepId,
      index,
      title: String(step.title || stepId),
      text: String(step.text || ""),
      ...(step.groupNumber?{groupNumber:Number(step.groupNumber)}:{}),
      ...(step.groupDocument?{groupDocument:String(step.groupDocument)}:{}),
      dependencies: [...new Set((step.dependencies || []).map(String))],
      status: "pending",
      reviseDefectIds: [],
      coveredDefectIds: [...new Set((step.coveredDefectIds || step.defectIds || []).map(String))]
    };
  });
  for (const step of result) for (const dependency of step.dependencies) assert(ids.has(dependency), `Unknown step dependency: ${dependency}.`);
  return result;
}

function readyStep(steps) {
  const accepted = new Set((steps || []).filter(step => step.status === "accepted").map(step => step.stepId));
  return (steps || []).find(step => step.status !== "accepted" && step.dependencies.every(dependency => accepted.has(dependency))) || null;
}

function beginImplementation(flow, steps = null) {
  if (flow.usePlan && Array.isArray(steps)) {
    const normalized = normalizedSteps(steps);
    flow.steps = flow.implementationMode === "whole"
      ? [{stepId:"whole-implementation",index:0,title:"Выполнение полного принятого плана",text:normalized.map(step=>step.text).join("\n\n"),dependencies:[],status:"pending",reviseDefectIds:[],coveredDefectIds:[]}]
      : normalized;
  }
  const step=readyStep(flow.steps);
  delete flow.plan.preserveAcceptedSteps;delete flow.plan.manualChangeRequest;
  if(step){step.status="working";setCurrent(flow,OPERATIONS.STEP_EXECUTOR,{stepId:step.stepId});return;}
  const audit=nextAudit(flow);assert(audit,"At least one final auditor is required.");audit.status="running";setCurrent(flow,OPERATIONS.FINAL_AUDITOR,{auditId:audit.auditId});
}

function nextAudit(flow) { return (flow.audits || []).find(audit => ["pending", "stale"].includes(audit.status)) || null; }
function currentFixCycle(flow) { return (flow.fixCycles || []).find(cycle => cycle.status !== "completed") || flow.fixCycles?.at(-1) || null; }

function repairNeedsPlan(flow) { return flow.usePlan !== false && flow.implementationMode === "steps"; }

function finishRepairCycle(flow, cycle) {
  cycle.status = "completed";
  cycle.updatedAt = now();
  if (cycle.changed) {
    flow.candidateVersion += 1;
  }
  flow.candidateRootHash = null;
  const audit = flow.audits.find(item => item.auditId === cycle.auditId);
  assert(audit, "Fix cycle owner audit is missing.");
  audit.status = "running";
  audit.candidateVersion = null;
  audit.issues = [];
  setCurrent(flow, OPERATIONS.FINAL_AUDITOR, {auditId: audit.auditId, candidateVersion:flow.candidateVersion});
}

function acceptRepairStep(flow, cycle, step) {
  step.status = "accepted";
  const covered = new Set([...(step.coveredDefectIds||[]),...(step.reviseDefectIds||[])]);
  flow.defects = resolveDefects(flow.defects, defect => covered.has(defect.defectId)||(defect.origin?.kind==="repair-step"&&defect.origin?.value===step.stepId&&defect.origin?.fixCycleId===cycle.fixCycleId));
  step.reviseDefectIds=[];
  const next = readyStep(cycle.steps);
  if (next) {
    next.status = "working";
    setCurrent(flow, OPERATIONS.REPAIR_EXECUTOR, {fixCycleId: cycle.fixCycleId, stepId: next.stepId});
  } else finishRepairCycle(flow, cycle);
}

function setCurrent(flow, kind, input = {}) {
  flow.current = operation(kind, {...input, attempt: Number(flow.current?.attempt || 0) + 1});
  flow.updatedAt = now();
  return flow;
}

function pause(flow, reason) {
  flow.taskState = "paused";
  flow.pause = {reason: String(reason || "Требуется внешнее условие."), operation: clone(flow.current), canResume: true, pausedAt: now()};
  flow.current.status = "paused";
  flow.updatedAt = now();
  return {flow, directive: "pause"};
}

function begin(flow) {
  const next = clone(flow);
  if (next.taskState === "completed") return next;
  expandLegacyWholeFinalAudit(next);
  // Reorder only a verification sequence that has never started; keep active historical operations intact.
  if(next.current?.kind!==OPERATIONS.FINAL_AUDITOR && !(next.fixCycles||[]).length && next.audits.every(audit=>audit.status==="pending")) {
    next.audits=[...next.audits.filter(audit=>audit.auditId!=="functional"),...next.audits.filter(audit=>audit.auditId==="functional")];
  }
  next.taskState = "running";
  next.pause = null;
  next.failure = null;
  if (next.current?.status === "paused") next.current.status = "pending";
  next.updatedAt = now();
  return next;
}

function markOperationRunning(flow) {
  const next = clone(flow);
  assert(next.taskState === "running", "Only a running flow can dispatch an operation.");
  assert(next.current && next.current.kind !== OPERATIONS.COMPLETE, "No operation is available for dispatch.");
  next.current.status = "running";
  next.current.updatedAt = now();
  next.updatedAt = now();
  return next;
}

function reviseProgress(flow, {key, issues, changed}) {
  const signature = issues.map(defectSignature).sort().join("|");
  const previous = flow.noProgress[key] || {signature: null, repeats: 0, contextReplaced: false};
  const stalled = changed === false && previous.signature === signature;
  const record = {signature, repeats: stalled ? previous.repeats + 1 : 0, contextReplaced: previous.contextReplaced, updatedAt: now()};
  let directive = "continue";
  if (stalled && !record.contextReplaced) {
    record.contextReplaced = true;
    flow.contextResets[key] = Number(flow.contextResets[key] || 0) + 1;
    directive = "replace-context";
  } else if (stalled && record.contextReplaced) directive = "pause-no-progress";
  flow.noProgress[key] = record;
  return directive;
}

function applyAuthorResult(value, rawResult, meta = {}) {
  const flow = clone(value);
  const result = validateAuthorResult(rawResult);
  const kind = flow.current?.kind;
  assert(AUTHOR_OPERATIONS.has(kind), `Operation ${kind} does not accept an author result.`);
  if (result.status === "blocked") return pause(flow, result.reason);
  flow.current.status = "completed";
  flow.current.summary = result.summary;
  flow.current.updatedAt = now();

  if (kind === OPERATIONS.ANALYSIS) {
    const completedPass=Number(flow.current.analysisPass||flow.analysis.currentPass||1),passes=[...(flow.analysis.passes||[]),{pass:completedPass,summary:result.summary,completedAt:now()}];
    flow.analysis = {...flow.analysis, passes, summary:passes.map(item=>item.summary).join("\n\n")};
    if(completedPass<Number(flow.analysis.totalPasses||1)){
      flow.analysis.status="running";flow.analysis.currentPass=completedPass+1;setCurrent(flow,OPERATIONS.ANALYSIS,{analysisPass:completedPass+1});
    }else{
      flow.analysis.status="completed";flow.analysis.currentPass=completedPass;
      if(flow.usePlan||flow.useVerificationPlan)setCurrent(flow, OPERATIONS.PLAN_AUTHOR,{planningStage:flow.plan.stage});
      else {const step=readyStep(flow.steps);step.status="working";setCurrent(flow,OPERATIONS.STEP_EXECUTOR,{stepId:step.stepId});}
    }
  } else if (kind === OPERATIONS.PLAN_AUTHOR) {
    flow.plan.lastChanged = Boolean(meta.changed);
    flow.plan.status = "reviewing";
    setCurrent(flow, OPERATIONS.PLAN_REVIEWER,{planningStage:flow.plan.stage,groupNumber:flow.current.groupNumber});
  } else if (kind === OPERATIONS.STEP_EXECUTOR) {
    const step = flow.steps.find(item => item.stepId === flow.current.stepId);
    assert(step, "Current implementation step is missing.");
    step.lastChanged = Boolean(meta.changed);
    step.lastSummary = result.summary;
    if(meta.changed){flow.candidateVersion+=1;flow.candidateRootHash=null;flow.audits=flow.audits.map(audit=>audit.status==="pass"?{...audit,status:"stale"}:audit);}
    if (flow.stepCheckEnabled !== false && (meta.changed !== false || meta.hasUnknownFileEffects)) {
      step.status = "checking";
      setCurrent(flow, OPERATIONS.STEP_VERIFIER, {stepId: step.stepId});
    } else {
      step.status = "accepted";
      const next = readyStep(flow.steps);
      if (next) {
        next.status = "working";
        setCurrent(flow, OPERATIONS.STEP_EXECUTOR, {stepId: next.stepId});
      } else {
        const audit = nextAudit(flow);
        assert(audit, "At least one final auditor is required.");
        audit.status = "running";
        setCurrent(flow, OPERATIONS.FINAL_AUDITOR, {auditId: audit.auditId, candidateVersion:flow.candidateVersion});
      }
    }
  } else if (kind === OPERATIONS.REPAIR_PLANNER) {
    const cycle = currentFixCycle(flow);
    assert(cycle, "Current fix cycle is missing.");
    cycle.planStatus = "reviewing";
    cycle.lastPlanChanged = Boolean(meta.changed);
    setCurrent(flow, OPERATIONS.REPAIR_PLAN_REVIEWER, {fixCycleId: cycle.fixCycleId});
  } else if (kind === OPERATIONS.REPAIR_EXECUTOR) {
    const cycle = currentFixCycle(flow);
    const step = cycle?.steps?.find(item => item.stepId === flow.current.stepId);
    assert(step, "Current repair step is missing.");
    step.lastChanged = Boolean(meta.changed);
    step.lastSummary = result.summary;
    cycle.changed=Boolean(cycle.changed||meta.changed);
    if (flow.stepCheckEnabled !== false && (meta.changed !== false || meta.hasUnknownFileEffects)) {
      step.status = "checking";
      setCurrent(flow, OPERATIONS.REPAIR_VERIFIER, {fixCycleId: cycle.fixCycleId, stepId: step.stepId});
    } else acceptRepairStep(flow, cycle, step);
  }
  flow.updatedAt = now();
  return {flow, directive: "continue"};
}

function applyReviewResult(value, rawResult, meta = {}) {
  const flow = clone(value);
  const result = validateReviewResult(rawResult, {projectRoot: meta.projectRoot || null});
  const kind = flow.current?.kind;
  assert(REVIEW_OPERATIONS.has(kind), `Operation ${kind} does not accept a review result.`);
  if (result.verdict === "blocked") return pause(flow, result.reason);
  flow.current.status = result.verdict;
  flow.current.updatedAt = now();

  if (kind === OPERATIONS.PLAN_REVIEWER) {
    if (result.verdict === "revise") {
      const stage=flow.plan.stage||"map",groupSuffix=flow.current.groupNumber?`:group-${flow.current.groupNumber}`:"";
      const attemptKey=`${stage}${groupSuffix}`,reviewAttempts={...(flow.plan.reviewAttempts||{}),[attemptKey]:Number(flow.plan.reviewAttempts?.[attemptKey]||0)+1};flow.plan.reviewAttempts=reviewAttempts;
      if(reviewAttempts[attemptKey]>=7){const message=`План не прошёл рецензию после 7 циклов исправления: ${attemptKey}. Замечания сохранены.`;flow.taskState="failed";flow.current.status="failed";flow.failure={class:"plan-review-limit",code:"PLAN_REVIEW_LIMIT",message,stage,failedAt:now()};flow.updatedAt=now();return {flow,directive:"needs-attention"};}
      const originValue=`main:${stage}${groupSuffix}`,merged=mergeDefects(flow,result.issues,{kind:"plan",value:originValue});flow.defects=merged.defects;
      flow.plan.status = "revising";
      flow.plan.reviewIssues = result.issues.map((issue,index)=>({...clone(issue),defectId:merged.defectIds[index]}));
      const directive=reviseProgress(flow,{key:`plan:${stage}${groupSuffix}`,issues:result.issues,changed:flow.plan.lastChanged});
      setCurrent(flow, OPERATIONS.PLAN_AUTHOR,{planningStage:stage,groupNumber:flow.current.groupNumber});
      if(directive==="pause-no-progress")return pause(flow,"Основной план повторяет те же дефекты без изменений после замены контекста.");
      return {flow,directive};
    } else {
      const stage=flow.plan.stage||"map",groupNumber=Number(flow.current.groupNumber||0);
      flow.defects=resolveDefects(flow.defects,defect=>defect.origin?.kind==="plan"&&String(defect.origin?.value||"").startsWith(`main:${stage}`));
      flow.plan.reviewIssues = [];
      if(stage==="map"){
        if(!Array.isArray(meta.planGroups)&&Array.isArray(meta.steps)){
          flow.plan.status="accepted";flow.plan.acceptedRevision=meta.planRevision??flow.plan.acceptedRevision;beginImplementation(flow,meta.steps);
          flow.updatedAt=now();return {flow,directive:"continue"};
        }
        flow.plan.groups=clone(meta.planGroups||[]);assert(flow.plan.groups.length,"Accepted PLAN.json has no groups.");
        flow.plan.currentGroupIndex=0;flow.plan.stage="group";flow.plan.status="drafting";
        setCurrent(flow,OPERATIONS.PLAN_AUTHOR,{planningStage:"group",groupNumber:Number(flow.plan.groups[0].number)});
      }else if(stage==="group"){
        const index=flow.plan.groups.findIndex(group=>Number(group.number)===groupNumber);assert(index>=0,"Reviewed group is absent from PLAN.json.");
        flow.plan.groups[index]={...flow.plan.groups[index],status:"accepted"};
        const nextIndex=index+1;
        if(nextIndex<flow.plan.groups.length){flow.plan.currentGroupIndex=nextIndex;flow.plan.status="drafting";setCurrent(flow,OPERATIONS.PLAN_AUTHOR,{planningStage:"group",groupNumber:Number(flow.plan.groups[nextIndex].number)});}
        else {flow.plan.stage="whole";flow.plan.status="reviewing";setCurrent(flow,OPERATIONS.PLAN_REVIEWER,{planningStage:"whole"});}
      }else if(stage==="whole"&&flow.useVerificationPlan){
        flow.plan.stage="verification";flow.plan.status="drafting";setCurrent(flow,OPERATIONS.PLAN_AUTHOR,{planningStage:"verification"});
      }else if(stage==="verification"||stage==="whole"){
        flow.plan.status=flow.usePlan?"accepted":"skipped";flow.plan.acceptedRevision=meta.planRevision??flow.plan.acceptedRevision;
        configureVerificationAudits(flow,meta.verificationChecks||flow.verificationChecks||[]);
        beginImplementation(flow,flow.usePlan?meta.steps:null);
      }else fail(`Unknown planning stage: ${stage}.`);
    }
  } else if (kind === OPERATIONS.STEP_VERIFIER) {
    const step = flow.steps.find(item => item.stepId === flow.current.stepId);
    assert(step, "Current implementation step is missing.");
    if (result.verdict === "revise") {
      const merged = mergeDefects(flow, result.issues, {kind: "step", value: step.stepId});
      flow.defects = merged.defects;
      step.status = "revising";
      step.reviseDefectIds = merged.defectIds;
      const directive = reviseProgress(flow, {key: `step:${step.stepId}`, issues: result.issues, changed: step.lastChanged});
      setCurrent(flow, OPERATIONS.STEP_EXECUTOR, {stepId: step.stepId});
      if (directive === "pause-no-progress") return pause(flow, `Шаг ${step.stepId} повторяет те же дефекты без изменений после замены контекста.`);
      return {flow, directive};
    }
    step.status = "accepted";
    flow.defects = resolveDefects(flow.defects, defect => defect.origin?.kind === "step" && defect.origin?.value === step.stepId);
    const next = readyStep(flow.steps);
    if (next) {
      next.status = "working";
      setCurrent(flow, OPERATIONS.STEP_EXECUTOR, {stepId: next.stepId});
    } else {
      const audit = nextAudit(flow);
      assert(audit, "At least one final auditor is required.");
      audit.status = "running";
      setCurrent(flow, OPERATIONS.FINAL_AUDITOR, {auditId: audit.auditId, candidateVersion:flow.candidateVersion});
    }
  } else if (kind === OPERATIONS.FINAL_AUDITOR) {
    const audit = flow.audits.find(item => item.auditId === flow.current.auditId);
    assert(audit, "Current final auditor is missing.");
    audit.candidateVersion = flow.candidateVersion;
    audit.issues = clone(result.issues);
    if (result.verdict === "revise") {
      audit.status = "revise";
      audit.correctionCycles=Number(audit.correctionCycles||0)+1;
      const merged = mergeDefects(flow, result.issues, {kind: "audit", value: audit.auditId, candidateVersion: flow.candidateVersion});
      flow.defects = merged.defects;
      if(audit.correctionCycles>Number(flow.maxCorrectionCycles||3)){
        const message=`Достигнут лимит циклов исправления проверочной единицы ${audit.auditId}: ${flow.maxCorrectionCycles}. Оставшиеся дефекты сохранены.`;
        flow.taskState="failed";flow.current.status="failed";flow.failure={class:"correction-limit",code:"MAX_CORRECTION_CYCLES",message,auditId:audit.auditId,failedAt:now()};flow.updatedAt=now();return {flow,directive:"needs-attention"};
      }
      const planned = repairNeedsPlan(flow);
      const cycle = {fixCycleId: id("fix"), auditId:audit.auditId, index: flow.fixCycles.length + 1, strategy:planned?"planned-steps":"direct", status: planned?"planning":"executing", planStatus: planned?"drafting":"skipped", defectIds: merged.defectIds, steps: [], createdAt: now(), updatedAt: now()};
      flow.fixCycles.push(cycle);
      flow.defects = flow.defects.map(defect => merged.defectIds.includes(defect.defectId) ? {...defect, status: "in_repair", fixCycleId: cycle.fixCycleId, updatedAt: now()} : defect);
      if (planned) setCurrent(flow, OPERATIONS.REPAIR_PLANNER, {fixCycleId: cycle.fixCycleId});
      else {
        const mainStep=flow.steps.find(step=>["direct-implementation","whole-implementation"].includes(step.stepId))||flow.steps[0];
        const step={stepId:`direct-fix-${cycle.index}`,index:0,title:`Исправить замечания ${audit.auditId}`,text:result.issues.map(issue=>`${issue.problem}: ${issue.expected}`).join("\n"),dependencies:[],status:"working",reviseDefectIds:[],coveredDefectIds:[...merged.defectIds]};
        cycle.steps=[step];
        setCurrent(flow, OPERATIONS.REPAIR_EXECUTOR, {fixCycleId:cycle.fixCycleId,stepId:step.stepId,contextKey:contextKeyFor(OPERATIONS.STEP_EXECUTOR,{stepId:mainStep?.stepId||"direct-implementation"})});
      }
    } else {
      audit.status = "pass";
      flow.defects = resolveDefects(flow.defects, defect => defect.origin?.kind === "audit" && defect.origin?.value === audit.auditId);
      const next = nextAudit(flow);
      if (next) {
        next.status = "running";
        setCurrent(flow, OPERATIONS.FINAL_AUDITOR, {auditId: next.auditId, candidateVersion:flow.candidateVersion});
      } else {
        const open = flow.defects.filter(defect => defect.status !== "resolved");
        if (open.length) fail("All final auditors passed while open defects remain.");
        if (meta.hasUnknownFileEffects) return pause(flow, "Перед завершением остались файловые эффекты в состоянии unknown.");
        flow.taskState = "completed";
        setCurrent(flow, OPERATIONS.COMPLETE);
      }
    }
  } else if (kind === OPERATIONS.REPAIR_PLAN_REVIEWER) {
    const cycle = currentFixCycle(flow);
    assert(cycle, "Current fix cycle is missing.");
    if (result.verdict === "revise") {
      const merged=mergeDefects(flow,result.issues,{kind:"repair-plan",value:cycle.fixCycleId});flow.defects=merged.defects;
      cycle.planStatus = "revising";
      cycle.reviewIssues = result.issues.map((issue,index)=>({...clone(issue),defectId:merged.defectIds[index]}));
      const directive=reviseProgress(flow,{key:`repair-plan:${cycle.fixCycleId}`,issues:result.issues,changed:cycle.lastPlanChanged});
      setCurrent(flow, OPERATIONS.REPAIR_PLANNER, {fixCycleId: cycle.fixCycleId});
      if(directive==="pause-no-progress")return pause(flow,`План исправлений ${cycle.fixCycleId} повторяет те же дефекты без изменений после замены контекста.`);
      return {flow,directive};
    } else {
      const targetIds = new Set(cycle.defectIds.map(String));
      const planIssueIds = new Set(flow.defects.filter(defect=>defect.status!=="resolved"&&defect.origin?.kind==="repair-plan"&&defect.origin?.value===cycle.fixCycleId).map(defect=>defect.defectId));
      const repairSteps = normalizedSteps(meta.steps, {repair: true}).map(step=>({...step,coveredDefectIds:step.coveredDefectIds.filter(defectId=>targetIds.has(defectId))}));
      const covered = new Set(repairSteps.flatMap(step => step.coveredDefectIds));
      const referenced = new Set(normalizedSteps(meta.steps, {repair: true}).flatMap(step => step.coveredDefectIds));
      for (const defectId of targetIds) assert(covered.has(defectId), `Repair plan does not cover ${defectId}; covered: ${[...covered].join(", ") || "none"}.`);
      for (const defectId of referenced) assert(targetIds.has(defectId)||planIssueIds.has(defectId), `Repair plan references unknown or resolved defect ${defectId}.`);
      flow.defects=resolveDefects(flow.defects,defect=>defect.origin?.kind==="repair-plan"&&defect.origin?.value===cycle.fixCycleId);
      cycle.planStatus = "accepted";
      cycle.steps = repairSteps;
      cycle.reviewIssues = [];
      const step = readyStep(cycle.steps);
      step.status = "working";
      setCurrent(flow, OPERATIONS.REPAIR_EXECUTOR, {fixCycleId: cycle.fixCycleId, stepId: step.stepId});
    }
  } else if (kind === OPERATIONS.REPAIR_VERIFIER) {
    const cycle = currentFixCycle(flow);
    const step = cycle?.steps?.find(item => item.stepId === flow.current.stepId);
    assert(step, "Current repair step is missing.");
    if (result.verdict === "revise") {
      const planIssues=result.issues.filter(issue=>issue.scope?.kind==="project"&&String(issue.scope?.value||"").trim().toLowerCase()==="repair-plan");
      if(planIssues.length){const merged=mergeDefects(flow,result.issues,{kind:"repair-plan",value:cycle.fixCycleId});flow.defects=resolveDefects(merged.defects,defect=>defect.origin?.kind==="repair-step"&&defect.origin?.fixCycleId===cycle.fixCycleId);cycle.status="planning";cycle.planStatus="revising";cycle.steps=[];cycle.reviewIssues=result.issues.map((issue,index)=>({...clone(issue),defectId:merged.defectIds[index]}));setCurrent(flow,OPERATIONS.REPAIR_PLANNER,{fixCycleId:cycle.fixCycleId});flow.updatedAt=now();return {flow,directive:"continue"};}
      const merged = mergeDefects(flow, result.issues, {kind: "repair-step", value: step.stepId, fixCycleId: cycle.fixCycleId});
      flow.defects = merged.defects;
      step.status = "revising";
      step.reviseDefectIds = merged.defectIds;
      const directive = reviseProgress(flow, {key: `repair:${cycle.fixCycleId}:${step.stepId}`, issues: result.issues, changed: step.lastChanged});
      setCurrent(flow, OPERATIONS.REPAIR_EXECUTOR, {fixCycleId: cycle.fixCycleId, stepId: step.stepId});
      if (directive === "pause-no-progress") return pause(flow, `Ремонтный шаг ${step.stepId} повторяет те же дефекты без изменений после замены контекста.`);
      return {flow, directive};
    }
    acceptRepairStep(flow, cycle, step);
  }
  flow.updatedAt = now();
  return {flow, directive: "continue"};
}

function resumeFlow(value) {
  const flow = begin(value);
  return flow;
}

function validateFlow(flow) {
  assert(flow && flow.version === FLOW_VERSION && flow.owner === FLOW_OWNER, "Expected LightweightExecutionFlow.v1.");
  assert(TASK_STATES.includes(flow.taskState), "Unknown lightweight task state.");
  assert(flow.stepCheckEnabled === undefined || typeof flow.stepCheckEnabled === "boolean", "Invalid lightweight step-check policy.");
  assert(flow.plan && PLAN_STATES.includes(flow.plan.status), "Unknown lightweight plan state.");
  assert(Array.isArray(flow.steps) && flow.steps.every(step => STEP_STATES.includes(step.status)), "Unknown lightweight step state.");
  assert(Array.isArray(flow.audits) && flow.audits.every(audit => AUDIT_STATES.includes(audit.status)), "Unknown lightweight audit state.");
  assert(Array.isArray(flow.defects) && flow.defects.every(defect => DEFECT_STATES.includes(defect.status)), "Unknown lightweight defect state.");
  assert(flow.current && Object.values(OPERATIONS).includes(flow.current.kind), "Unknown lightweight operation.");
  return flow;
}

function phaseForFlow(flow) {
  if (flow.taskState === "idle") return "discussion";
  if (flow.taskState === "paused") return "paused";
  if (flow.taskState === "completed") return "completed";
  if (flow.taskState === "failed") return "needs-attention";
  return ({
    [OPERATIONS.ANALYSIS]: "analysis",
    [OPERATIONS.PLAN_AUTHOR]: "analysis",
    [OPERATIONS.PLAN_REVIEWER]: "analysis",
    [OPERATIONS.STEP_EXECUTOR]: "implementation",
    [OPERATIONS.STEP_VERIFIER]: "step-verification",
    [OPERATIONS.FINAL_AUDITOR]: "final-verification",
    [OPERATIONS.REPAIR_PLANNER]: "analysis",
    [OPERATIONS.REPAIR_PLAN_REVIEWER]: "analysis",
    [OPERATIONS.REPAIR_EXECUTOR]: "implementation",
    [OPERATIONS.REPAIR_VERIFIER]: "step-verification",
    [OPERATIONS.COMPLETE]: "completed"
  })[flow.current?.kind] || "discussion";
}

module.exports = {
  FLOW_VERSION, FLOW_OWNER, TASK_STATES, PLAN_STATES, STEP_STATES, AUDIT_STATES, DEFECT_STATES, OPERATIONS,
  AUTHOR_OPERATIONS, REVIEW_OPERATIONS, createFlow, begin, resumeFlow, markOperationRunning, validateAuthorResult,
  validateReviewResult, validateIssue, applyAuthorResult, applyReviewResult, validateFlow, phaseForFlow,
  normalizedSteps, readyStep, normalizeAuditorIds, contextKeyFor, roleForOperation
};
