"use strict";
const {normalizeProtectedPath}=require("./protected-paths");

const crypto = require("node:crypto");

const SESSION_MODES = new Set(["quick", "structured"]);
const LEGACY_SESSION_MODES = new Set(["semantic"]);
const SCOPE_STRATEGIES = new Set(["whole", "semantic-parts"]);
const SESSION_PHASES = new Set([
  "draft", "preparing-check", "reviewing-check-brief", "mapping-scope", "analyzing-parts", "reviewing-scope", "preparing-plan", "reviewing-plan",
  "auditing", "reviewing-audit", "grouping-fixes", "deep-fix-analysis",
  "reviewing-findings", "reviewing-fix-plan", "preparing-fix-specifications", "preparing-campaign", "fixing", "integration-verify",
  "reauditing", "complete", "attention", "paused", "stopped", "waiting-permission",
  "recovery-required"
]);
const CRITERION_STATES = new Set([
  "proposed", "included", "running", "passed-no-findings", "produced-finding",
  "unverified", "blocked", "excluded"
]);

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, stableValue(value[key])]));
}

function canonicalHash(value) {
  return crypto.createHash("sha256").update(JSON.stringify(stableValue(value))).digest("hex");
}

function text(value, field, {required = false, max = 10000} = {}) {
  const result = String(value ?? "").trim();
  if (required && !result) throw Object.assign(new Error(`${field} is required.`), {code:"INVALID_PROJECT_CHECK_INPUT"});
  if (result.length > max) throw Object.assign(new Error(`${field} is too long.`), {code:"INVALID_PROJECT_CHECK_INPUT"});
  return result;
}

function stringList(value, field, limit = 1000) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > limit) throw Object.assign(new Error(`${field} must be an array.`), {code:"INVALID_PROJECT_CHECK_INPUT"});
  return [...new Set(value.map(item => text(item, field, {required:true, max:500})))];
}

function pathLikeUnsafe(value) {
  const normalized=String(value||"").replace(/\\/gu,"/");
  return normalized.includes("\0")||normalized.startsWith("/")||/^[a-z]:/iu.test(normalized)||normalized.split("/").includes("..");
}

function dynamicSetup(input = {}) {
  const command=input.command&&typeof input.command==="object"?input.command:{};
  const http=input.http&&typeof input.http==="object"?input.http:{};
  const visual=input.visual&&typeof input.visual==="object"?input.visual:{};
  const objectList=(value,field,limit=50)=>{
    if(value==null)return [];
    if(!Array.isArray(value)||value.length>limit||value.some(item=>!item||typeof item!=="object"||Array.isArray(item)))throw Object.assign(new Error(`${field} must be an array of objects.`),{code:"INVALID_PROJECT_CHECK_INPUT"});
    return structuredClone(value);
  };
  const headers=value=>{
    if(value==null)return {};
    if(typeof value!=="object"||Array.isArray(value)||Object.keys(value).length>100)throw Object.assign(new Error("dynamic.http.headers must be an object."),{code:"INVALID_PROJECT_CHECK_INPUT"});
    return Object.fromEntries(Object.entries(value).map(([key,item])=>[text(key,"dynamic.http.headers",{required:true,max:200}),text(item,"dynamic.http.headers",{max:2000})]));
  };
  const common=value=>({
    executionWorkspace:text(value.executionWorkspace||"ephemeral-copy","dynamic.executionWorkspace",{required:true,max:500}),
    profile:text(value.profile||"disposable","dynamic.profile",{required:true,max:500}),
    environmentClass:text(value.environmentClass||"isolated","dynamic.environmentClass",{required:true,max:500}),
    environment:stringList(value.environment,"dynamic.environment",100),
    services:objectList(value.services,"dynamic.services"),cleanup:objectList(value.cleanup,"dynamic.cleanup"),
    sideEffects:stringList(value.sideEffects,"dynamic.sideEffects",50)
  });
  return {
    command:{...common(command),argv:stringList(command.argv,"dynamic.command.argv",100),cwd:text(command.cwd||".","dynamic.command.cwd",{required:true,max:500}),timeoutMs:Math.max(1,Math.min(3600000,Number(command.timeoutMs)||120000))},
    http:{...common(http),url:text(http.url||"","dynamic.http.url",{max:4000}),httpMethod:text(http.httpMethod||"GET","dynamic.http.httpMethod",{required:true,max:20}).toUpperCase(),headers:headers(http.headers),body:http.body==null?null:text(http.body,"dynamic.http.body",{max:100000}),timeoutMs:Math.max(1,Math.min(3600000,Number(http.timeoutMs)||30000))},
    visual:{...common(visual),url:text(visual.url||"","dynamic.visual.url",{max:4000}),htmlPath:text(visual.htmlPath||"","dynamic.visual.htmlPath",{max:1000}),viewports:objectList(visual.viewports,"dynamic.visual.viewports",20),states:stringList(visual.states,"dynamic.visual.states",20),stateSelectors:visual.stateSelectors&&typeof visual.stateSelectors==="object"&&!Array.isArray(visual.stateSelectors)?structuredClone(visual.stateSelectors):{},timeoutMs:Math.max(1,Math.min(3600000,Number(visual.timeoutMs)||120000))}
  };
}

function normalizeCreateInput(input = {}) {
  const requestedMode = text(input.mode || "structured", "mode"), legacySemantic = requestedMode === "semantic";
  const mode = legacySemantic ? "quick" : requestedMode;
  if (!SESSION_MODES.has(mode)) throw Object.assign(new Error("Unknown project check mode."), {code:"INVALID_PROJECT_CHECK_MODE"});
  const requestedStrategy = text(input.scopeStrategy || (legacySemantic ? "semantic-parts" : "whole"), "scopeStrategy");
  const scopeStrategy = SCOPE_STRATEGIES.has(requestedStrategy) ? requestedStrategy : "whole";
  const scopeKind = input.scopeKind === "selection" ? "selection" : "whole-project";
  const totalPasses = mode !== "structured" ? Math.max(1, Math.min(5, Math.trunc(Number(input.totalPasses) || 2))) : null;
  const checkerIds = stringList(Array.isArray(input.checkerIds) ? input.checkerIds : ["security", "performance", "reliability"], "checkerIds", 20);
  if (!checkerIds.length) throw Object.assign(new Error("At least one checker is required."), {code:"INVALID_PROJECT_CHECK_INPUT"});
  const policyValue = value => new Set(["forbidden", "allowed-if-needed", "allowed", "required"]).has(value) ? value : "forbidden";
  const profileSource=input.roleProfiles&&typeof input.roleProfiles==="object"&&!Array.isArray(input.roleProfiles)?input.roleProfiles:{},roleProfiles={};
  for(const role of ["advisor","checkers","analysis","executor","control","specAuthor","specAnalyzer","specEditor"]){const source=profileSource[role]&&typeof profileSource[role]==="object"?profileSource[role]:{},modelId=text(source.modelId||"",`roleProfiles.${role}.modelId`,{max:200}),reasoningEffort=text(source.reasoningEffort||"",`roleProfiles.${role}.reasoningEffort`,{max:40});if(reasoningEffort&&!new Set(["low","medium","high","xhigh","max","ultra"]).has(reasoningEffort))throw Object.assign(new Error(`Unknown reasoning effort for ${role}.`),{code:"INVALID_PROJECT_CHECK_INPUT"});roleProfiles[role]={modelId,reasoningEffort,promptId:text(source.promptId||"",`roleProfiles.${role}.promptId`,{max:300}),...(Object.hasOwn(source,"instruction")?{instruction:text(source.instruction||"",`roleProfiles.${role}.instruction`,{max:20000})}:{})};}
  const checkerPolicies = {};
  const sourcePolicies = input.checkerPolicies && typeof input.checkerPolicies === "object" && !Array.isArray(input.checkerPolicies) ? input.checkerPolicies : {};
  for (const checkerId of checkerIds) {
    const source = sourcePolicies[checkerId] && typeof sourcePolicies[checkerId] === "object" ? sourcePolicies[checkerId] : {};
    checkerPolicies[checkerId] = {network:policyValue(source.network ?? input.network), visual:policyValue(source.visual ?? input.visual)};
  }
  const exclusions=stringList(input.exclusions, "exclusions", 500).map(value=>value.replace(/\\/gu,"/").replace(/^\.\//u,"").replace(/\/$/u,""));
  const protectedPaths=[...new Set(stringList(input.protectedPaths,"protectedPaths",500).map(normalizeProtectedPath))];
  const attachments=stringList(input.attachments, "attachments", 100).map(value=>value.replace(/\\/gu,"/").replace(/^\.\//u,"").replace(/\/$/u,""));
  if(exclusions.some(value=>!value||pathLikeUnsafe(value)))throw Object.assign(new Error("Exclusions must be relative project paths."),{code:"INVALID_PROJECT_CHECK_INPUT"});
  if(attachments.some(value=>!value||pathLikeUnsafe(value)))throw Object.assign(new Error("Attachments must be relative project paths."),{code:"INVALID_PROJECT_CHECK_INPUT"});
  if(attachments.some(value=>exclusions.some(excluded=>value===excluded||value.startsWith(`${excluded}/`))))throw Object.assign(new Error("An explicit attachment cannot also be excluded."),{code:"INVALID_PROJECT_CHECK_INPUT"});
  return {
    mode,
    scopeStrategy,
    title:text(input.title || (mode === "quick" ? "Быстрая проверка" : "Пошаговая проверка"), "title", {required:true, max:200}),
    instruction:text(input.instruction || "Проверить проект на безопасность, надёжность и производительность.", "instruction", {required:true, max:20000}),
    scopeKind,
    capsuleIds:scopeKind === "selection" ? stringList(input.capsuleIds, "capsuleIds") : [],
    groupIds:scopeKind === "selection" ? stringList(input.groupIds, "groupIds") : [],
    checkerIds,
    totalPasses,
    reviewPolicyDefault:input.reviewPolicyDefault === "required" ? "required" : "automatic",
    finalChecksEnabled:input.finalChecksEnabled !== false,
    participationMode:new Set(["user-led","collaborative","automatic"]).has(input.participationMode)?input.participationMode:"collaborative",
    permissionMode:new Set(["review-required","automatic-safe","project-full"]).has(input.permissionMode)
      ? input.permissionMode
      : input.participationMode==="automatic" ? "automatic-safe" : "review-required",
    retryBudget:Math.max(0,Math.min(10,Number.isInteger(Number(input.retryBudget))?Number(input.retryBudget):2)),
    goal:text(input.goal || input.instruction || "Проверить проект", "goal", {required:true, max:20000}),
    comments:text(input.comments || "", "comments", {max:20000}),
    exclusions,
    protectedPaths,
    attachments,
    allowedMethods:stringList(Array.isArray(input.allowedMethods) ? input.allowedMethods : ["static-read"], "allowedMethods", 20),
    visual:new Set(["forbidden", "allowed", "required"]).has(input.visual) ? input.visual : "forbidden",
    network:new Set(["forbidden", "allowed", "required"]).has(input.network) ? input.network : "forbidden",
    checkerPolicies,
    endpoints:stringList(input.endpoints, "endpoints", 100),
    dataClasses:stringList(Array.isArray(input.dataClasses) ? input.dataClasses : ["synthetic"], "dataClasses", 20),
    dynamic:dynamicSetup(input.dynamic),
    roleProfiles,
    specConsistencyEnabled:input.specConsistencyEnabled===true
  };
}

function assertExpectedRevision(session, expectedRevision) {
  if (expectedRevision == null) return;
  if (!Number.isInteger(expectedRevision) || expectedRevision !== session.revision) {
    throw Object.assign(new Error("Project check session revision is stale."), {code:"STALE_PROJECT_CHECK_REVISION", currentRevision:session.revision});
  }
}

function computeResult({criteria = [], findings = [], coverage = {},implementationSteps=[]} = {}) {
  const activeFindings = findings.filter(item => !["false-positive", "deferred", "excluded", "accepted-risk", "verified"].includes(item.state));
  const incomplete = criteria.filter(item => !["passed-no-findings", "produced-finding", "excluded"].includes(item.state));
  const gaps = Number(coverage.unsupported || 0) + Number(coverage.unreadable || 0) + Number(coverage.truncated || 0);
  const unverifiedSteps=implementationSteps.filter(item=>item.state==="unverified").length;
  if (activeFindings.length || incomplete.length || gaps||unverifiedSteps) {
    return {status:"attention", activeFindings:activeFindings.length, incompleteCriteria:incomplete.length, gaps,...(unverifiedSteps?{unverifiedSteps}: {})};
  }
  return {status:"complete", activeFindings:0, incompleteCriteria:0, gaps:0};
}

function createStepCheckLoop({implementationStepId, resultVersion, checks}) {
  if (!Array.isArray(checks)) throw new Error("CheckSteps must be an array.");
  return {
    implementationStepId:text(implementationStepId, "implementationStepId", {required:true}),
    resultVersion:Number(resultVersion) || 1,
    status:checks.length?"running":"unverified",
    ...(!checks.length?{reason:"no-local-checks"}:{}),
    checks:checks.map((check, index) => ({
      checkId:text(check.checkId || `check-${index + 1}`, "checkId", {required:true}),
      criterion:text(check.criterion, "criterion", {required:true}),
      method:text(check.method, "method", {required:true}),
      state:"pending",
      evidence:[]
    }))
  };
}

function stepCheckStatus(checks){
  if(checks.some(item=>item.state==="blocked"))return "blocked";
  if(checks.some(item=>item.state==="findings"))return "findings";
  if(checks.some(item=>!["pass","unverified"].includes(item.state)))return "running";
  return !checks.length||checks.some(item=>item.state==="unverified")?"unverified":"pass";
}
function stepExecutionAvailable(step){return step?.state==="confirmed"||(step?.state==="unverified"&&step.checkLoop?.status==="unverified"&&step.checkLoop?.execution?.completed===true);}

function recordStepCheck(loop, {checkId, outcome, evidence = [],reason=null}) {
  const check = loop.checks.find(item => item.checkId === checkId);
  if (!check) throw new Error("CheckStep does not exist.");
  if (!new Set(["pass", "findings", "blocked","unverified"]).has(outcome)) throw new Error("Unknown CheckStep outcome.");
  if (["pass","findings"].includes(outcome) && (!Array.isArray(evidence) || evidence.length === 0)) throw new Error("CheckStep evidence is required.");
  check.state = outcome;
  check.evidence = Array.isArray(evidence) ? evidence : [];
  check.reason=reason;
  loop.status=stepCheckStatus(loop.checks);
  return loop;
}

module.exports = {
  SESSION_MODES,
  LEGACY_SESSION_MODES,
  SCOPE_STRATEGIES,
  SESSION_PHASES,
  CRITERION_STATES,
  canonicalHash,
  normalizeCreateInput,
  assertExpectedRevision,
  computeResult,
  createStepCheckLoop,
  recordStepCheck,stepCheckStatus,stepExecutionAvailable
};
