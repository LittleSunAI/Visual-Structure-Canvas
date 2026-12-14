"use strict";

const {canonicalHash} = require("./domain");
const path=require("node:path");

const METHOD_KINDS = new Set(["static-read", "command", "http", "visual"]);

function text(value, fallback = "") { return String(value ?? fallback).trim(); }
function list(value) { return Array.isArray(value) ? value.map(item => String(item)).filter(Boolean) : []; }
function positiveInteger(value, fallback) { const result=Number(value);return Number.isInteger(result)&&result>0?result:fallback; }
function normalizedViewport(value) {
  const width=positiveInteger(value?.width,0),height=positiveInteger(value?.height,0);
  return width&&height?{width,height}:null;
}
function endpointCovers(endpoint,targetValue){try{const allowed=new URL(endpoint),target=new URL(targetValue),allowedPort=allowed.port||(allowed.protocol==="https:"?"443":allowed.protocol==="http:"?"80":""),targetPort=target.port||(target.protocol==="https:"?"443":target.protocol==="http:"?"80":""),prefix=allowed.pathname.endsWith("/")?allowed.pathname:`${allowed.pathname}/`;return allowed.protocol===target.protocol&&allowed.hostname.toLowerCase()===target.hostname.toLowerCase()&&allowedPort===targetPort&&(target.pathname===allowed.pathname||target.pathname.startsWith(prefix));}catch(_){return false;}}
function safeRelativePath(value){const normalized=path.normalize(String(value||"."));return !path.isAbsolute(normalized)&&!path.win32.isAbsolute(normalized)&&normalized!==".."&&!normalized.startsWith(`..${path.sep}`)&&!normalized.startsWith("../")&&!normalized.startsWith("..\\");}

function methodSpecification({definition, checker, setup}) {
  const method=definition.method;
  const configured=setup.dynamic?.[method]&&typeof setup.dynamic[method]==="object"?setup.dynamic[method]:{};
  const source={...configured,...definition};
  const checkerPolicy=setup.checkerPolicies?.[checker.checkerId]||{};
  const normalizePolicy=value=>value==="allowed-if-needed"?"allowed":value;
  const effectivePolicy=kind=>{
    const selected=checkerPolicy[kind]??setup[kind]??"forbidden";
    return selected==="forbidden"||source[kind]==="forbidden"?"forbidden":normalizePolicy(source[kind]||selected);
  };
  const common={
    criterionId:definition.criterionId,checkerId:checker.checkerId,method,cwd:text(source.cwd,"."),
    executionWorkspace:text(source.executionWorkspace,"ephemeral-copy"),profile:text(source.profile,"disposable"),
    environmentClass:text(source.environmentClass,"isolated"),environment:list(source.environment),
    dataClass:text(source.dataClass,setup.dataClasses?.[0]||"synthetic"),network:effectivePolicy("network"),
    visual:effectivePolicy("visual"),
    endpoints:list(source.endpoints?.length?source.endpoints:setup.endpoints),services:Array.isArray(source.services)?structuredClone(source.services):[],
    sideEffects:list(source.sideEffects),timeoutMs:positiveInteger(source.timeoutMs,120000),cleanup:Array.isArray(source.cleanup)?structuredClone(source.cleanup):[]
  };
  if(method==="command")return {...common,argv:list(source.argv)};
  if(method==="http"){const url=text(source.url,setup.endpoints?.[0]||"");return {...common,endpoints:common.endpoints.length?common.endpoints:url?[url]:[],url,httpMethod:text(source.httpMethod,"GET").toUpperCase(),headers:source.headers&&typeof source.headers==="object"&&!Array.isArray(source.headers)?structuredClone(source.headers):{},body:source.body??null};}
  const template=source.visualReviewTemplate||checker.visualReviewTemplate||{},htmlPath=text(source.htmlPath),explicitUrl=text(source.url||source.targetUrl),url=htmlPath?explicitUrl:text(explicitUrl,setup.endpoints?.[0]||"");
  return {...common,endpoints:common.endpoints.length?common.endpoints:url&&/^https?:/iu.test(url)?[url]:[],url,htmlPath,viewports:(source.viewports?.length?source.viewports:template.viewports||[]).map(normalizedViewport).filter(Boolean),states:list(source.states?.length?source.states:template.states?.length?template.states:["default"]),stateSelectors:source.stateSelectors&&typeof source.stateSelectors==="object"?structuredClone(source.stateSelectors):{},visualCriteria:list(template.criteria),visualGoal:text(template.goal)};
}

function specificationProblem(specification, availability) {
  if(availability?.available===false)return availability.reason||"method-adapter-unavailable";
  if(specification.services?.length&&availability?.supportsServices!==true)return "service-lifecycle-adapter-unavailable";
  if(specification.method==="command"&&(!specification.argv.length||specification.argv.some(item=>item.includes("\0"))))return "command-argv-required";
  if(specification.method==="command"&&!safeRelativePath(specification.cwd))return "command-cwd-invalid";
  if(specification.method==="http"){
    if(!specification.url)return "http-url-required";
    if(specification.network==="forbidden")return "network-not-allowed";
    try{const url=new URL(specification.url);if(!["http:","https:"].includes(url.protocol))return "http-url-invalid";}catch(_){return "http-url-invalid";}
    if(!specification.endpoints.some(endpoint=>endpointCovers(endpoint,specification.url)))return "http-endpoint-not-allowed";
  }
  if(specification.method==="visual"){
    if(specification.visual==="forbidden")return "visual-not-allowed";
    if(!specification.url&&!specification.htmlPath)return "visual-target-required";
    if(specification.htmlPath&&!safeRelativePath(specification.htmlPath))return "visual-html-path-invalid";
    if(!specification.viewports.length)return "visual-viewports-required";
    if(!specification.states.length)return "visual-states-required";
    if(specification.url&&/^https?:/iu.test(specification.url)&&specification.network==="forbidden")return "network-not-allowed";
    if(specification.url&&/^https?:/iu.test(specification.url)&&!specification.endpoints.some(endpoint=>endpointCovers(endpoint,specification.url)))return "visual-endpoint-not-allowed";
  }
  return null;
}

function validateDynamicMethod(value, availability = {available:true}) {
  if(!value||typeof value!=="object"||!METHOD_KINDS.has(value.method)||value.method==="static-read")throw Object.assign(new Error("Invalid dynamic method specification."),{code:"INVALID_DYNAMIC_METHOD_SPEC"});
  const problem=specificationProblem(value,availability);
  if(problem)throw Object.assign(new Error(`Incomplete dynamic method specification: ${problem}.`),{code:"INVALID_DYNAMIC_METHOD_SPEC",reason:problem});
  return structuredClone(value);
}

class CriteriaPlanService {
  constructor({methodAvailability = null} = {}) { this.methodAvailability = methodAvailability; }
  build({checkerSnapshots, scopeHash, setup, revision = 1}) {
    const allowedMethods = new Set(setup.allowedMethods || ["static-read"]);
    const criteria = checkerSnapshots.flatMap(checker => checker.criteria.map(criterion => {
      const definition = typeof criterion === "string" ? {criterionId:criterion, method:"static-read"} : criterion;
      const method = METHOD_KINDS.has(definition.method) ? definition.method : "static-read";
      const specification=method==="static-read"?null:methodSpecification({definition:{...definition,method},checker,setup});
      const blockedReason=!allowedMethods.has(method)?"method-not-allowed":method==="static-read"?null:specificationProblem(specification,this.methodAvailability?.[method]);
      return {
        criterionId:definition.criterionId,
        checkerId:checker.checkerId,
        title:definition.title || definition.criterionId,
        scopeHash,
        method,
        applicable:true,
        passCondition:definition.passCondition || "Метод завершён со свежим evidence без активной находки.",
        state:blockedReason?"blocked":"included",
        blockedReason,
        specification
      };
    }));
    const dynamicMethods = criteria.filter(item => item.method !== "static-read" && item.state === "included").map(item => structuredClone(item.specification));
    const plan = {revision, scopeHash, allowedMethods:[...allowedMethods],criteria, dynamicMethods};
    return {...plan, hash:canonicalHash(plan)};
  }

  revise(plan, delta = {}) {
    const originalCriteria=new Map((plan.criteria||[]).map(item=>[`${item.checkerId}\0${item.criterionId}`,item]));
    const requestedCriteria=Array.isArray(delta.criteria)?delta.criteria:plan.criteria||[];
    if(requestedCriteria.length!==originalCriteria.size)throw Object.assign(new Error("Reviewed criteria must preserve every planned criterion."),{code:"INVALID_CRITERIA_PLAN"});
    const seen=new Set(),criteria=requestedCriteria.map(requested=>{
      const key=`${requested?.checkerId||""}\0${requested?.criterionId||""}`,original=originalCriteria.get(key);
      if(!original||seen.has(key))throw Object.assign(new Error("Reviewed criteria contain an unknown or duplicate criterion."),{code:"INVALID_CRITERIA_PLAN",criterionId:requested?.criterionId||null});
      seen.add(key);
      const state=String(requested.state||original.state)==="excluded"?"excluded":"included";
      return {...structuredClone(original),passCondition:text(requested.passCondition,original.passCondition).slice(0,20000),state};
    });
    const dynamicKeys=new Set(criteria.filter(item=>item.method!=="static-read"&&item.state!=="excluded").map(item=>`${item.checkerId}\0${item.criterionId}`));
    const requestedMethods=Array.isArray(delta.dynamicMethods)?delta.dynamicMethods:plan.dynamicMethods||[],dynamicMethods=[],methodByCriterion=new Map();
    for(const requested of requestedMethods){
      const key=`${requested?.checkerId||""}\0${requested?.criterionId||""}`,original=originalCriteria.get(key);
      if(!original||original.method==="static-read"||requested.method!==original.method||!dynamicKeys.has(key)||methodByCriterion.has(key))throw Object.assign(new Error("Reviewed dynamic methods must match planned criteria."),{code:"INVALID_CRITERIA_PLAN",criterionId:requested?.criterionId||null});
      methodByCriterion.set(key,requested);
    }
    for(const item of criteria){
      if(item.state==="excluded")continue;
      const methodDenied=Array.isArray(plan.allowedMethods)?!plan.allowedMethods.includes(item.method):item.blockedReason==="method-not-allowed";
      if(item.method==="static-read"){item.blockedReason=methodDenied?"method-not-allowed":null;item.state=methodDenied?"blocked":"included";continue;}
      const key=`${item.checkerId}\0${item.criterionId}`,original=originalCriteria.get(key),specification=methodByCriterion.get(key)||(original.state==="blocked"?original.specification:null);
      if(!specification){
        if(original.state==="blocked"){item.state="blocked";continue;}
        throw Object.assign(new Error("Every included dynamic criterion requires a reviewed method specification."),{code:"INVALID_CRITERIA_PLAN"});
      }
      let problem=methodDenied?"method-not-allowed":null;
      if(!problem)try{validateDynamicMethod(specification,this.methodAvailability?.[item.method]);}catch(error){
        if(original.state!=="blocked")throw error;
        problem=error.reason||"invalid-method-parameters";
      }
      item.specification=structuredClone(specification);item.blockedReason=problem;item.state=problem?"blocked":"included";
      if(!problem)dynamicMethods.push(structuredClone(specification));
    }
    const next={...structuredClone(plan),criteria,dynamicMethods};
    next.revision = Number(plan.revision || 0) + 1;
    delete next.hash;
    next.hash = canonicalHash(next);
    return next;
  }
}

module.exports = {CriteriaPlanService, METHOD_KINDS, methodSpecification, specificationProblem, validateDynamicMethod, endpointCovers};
