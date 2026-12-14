"use strict";

const {redactText} = require("./redaction");

function evidenceBlobHashes(value,result=new Set()){
  if(Array.isArray(value)){for(const item of value)evidenceBlobHashes(item,result);return result;}
  if(!value||typeof value!=="object")return result;
  for(const [key,item] of Object.entries(value)){
    if(/blobHash$/iu.test(key)&&/^[a-f0-9]{64}$/u.test(String(item||"")))result.add(String(item));
    else evidenceBlobHashes(item,result);
  }
  return result;
}
function redactedValue(value){
  if(Array.isArray(value))return value.map(item=>redactedValue(item));
  if(value&&typeof value==="object")return Object.fromEntries(Object.entries(value).map(([name,item])=>[name,/^(?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|passwd|secret)$/iu.test(name)?"[REDACTED]":redactedValue(item)]));
  return typeof value==="string"?redactText(value):value;
}
function modelRunProvenance(session={}){
  const runs=(session.quickSeries?.passes||[]).map(item=>({kind:"quick-pass",pass:item.pass,turnId:item.turnId||null,modelId:item.modelId||null,reasoningEffort:item.reasoningEffort||null,usage:item.usage||null}));
  for(const group of session.fixAnalysis?.groups||[])if(group.analysis?.turnId)runs.push({kind:"fix-analysis",groupId:group.groupId,turnId:group.analysis.turnId,modelId:group.analysis.modelId||null,reasoningEffort:group.analysis.reasoningEffort||null,usage:group.analysis.usage||null});
  const planningAttempts=session.fixAnalysis?.globalPlan?.planningAttempts||[];
  if(planningAttempts.length)for(let index=0;index<planningAttempts.length;index+=1)runs.push({kind:"global-fix-plan",attempt:index+1,...planningAttempts[index]});
  else if(session.fixAnalysis?.globalPlan?.provenance)runs.push({kind:"global-fix-plan",...session.fixAnalysis.globalPlan.provenance});
  for(const loop of session.campaign?.stepChecks||[]){const execution=loop.execution||{};runs.push({kind:"implementation",stepId:loop.implementationStepId,threadId:execution.threadId||null,turnId:execution.turnId||null,modelId:execution.modelId||null,reasoningEffort:execution.reasoningEffort||null,usage:execution.usage||null});for(const check of loop.checks||[])for(const item of check.evidence||[])if(item.type==="managed-step-check")runs.push({kind:"step-check",stepId:loop.implementationStepId,checkId:check.checkId,threadId:item.threadId||null,turnId:item.turnId||null,modelId:item.modelId||null,reasoningEffort:item.reasoningEffort||null,usage:item.usage||null});}
  for(const conflict of session.campaign?.conflicts||[]){const run=conflict.modelRun;if(run?.turnId)runs.push({kind:"implementation-conflict",stepId:conflict.stepId,threadId:run.threadId||null,turnId:run.turnId,modelId:run.modelId||null,reasoningEffort:run.reasoningEffort||null,usage:run.usage||null});}
  for(const stepId of session.fixSpecificationSet?.order||[]){const unit=session.fixSpecificationSet.units?.[stepId];for(const [kind,ref] of [["fix-specification-author",unit?.draftRef],["fix-specification-check",unit?.checkRef]])if(ref?.receipt?.turnId)runs.push({kind,stepId,threadId:ref.receipt.threadId||null,turnId:ref.receipt.turnId,modelId:ref.receipt.modelId||null,reasoningEffort:ref.receipt.reasoningEffort||null,usage:ref.receipt.usage||null});}
  for(const [kind,ref] of [["fix-specification-analyze",session.fixSpecificationSet?.analysisRef],["fix-specification-set-check",session.fixSpecificationSet?.setCheckRef]])if(ref?.receipt?.turnId)runs.push({kind,threadId:ref.receipt.threadId||null,turnId:ref.receipt.turnId,modelId:ref.receipt.modelId||null,reasoningEffort:ref.receipt.reasoningEffort||null,usage:ref.receipt.usage||null});
  for(const item of session.evidence||[])if(item.type==="visual-observation")for(const observation of Array.isArray(item.preview)?item.preview:[])if(observation.assessmentTurnId)runs.push({kind:"visual-assessment",checkerId:item.checkerId||null,criterionId:item.criterionId||null,viewport:observation.viewport||null,state:observation.state||null,threadId:observation.assessmentThreadId||null,turnId:observation.assessmentTurnId,modelId:observation.assessmentModelId||null,reasoningEffort:observation.assessmentReasoningEffort||null,usage:observation.assessmentUsage||null});
  return runs;
}

class ProjectCheckReportService {
  create(session) {
    const coverage = session.inventory?.coverage || {};
    const gaps = {
      excluded:Number(coverage.excluded || 0), unsupported:Number(coverage.unsupported || 0),
      unreadable:Number(coverage.unreadable || 0), truncated:Number(coverage.truncated || 0),
      blocked:(session.criteria || []).filter(item => item.state === "blocked").length,
      unverified:(session.criteria || []).filter(item => item.state === "unverified").length
    };
    const quickJournals=session.quickPassJournals?.length?session.quickPassJournals:[session.quickPassJournal].filter(Boolean),quickChanges=quickJournals.flatMap(item=>item.records||[]);
    const report = {
      schemaVersion:1, sessionId:session.sessionId, title:session.title,mode:session.mode, completedAt:new Date().toISOString(),
      task:{goal:session.setup?.goal||null,comments:session.setup?.comments||null,participationMode:session.setup?.participationMode||null,permissionMode:session.setup?.permissionMode||null,retryBudget:session.setup?.retryBudget??null},
      instructionHash:session.instructionHash||null,checkerSnapshotHash:session.checkerSnapshotHash||null,checkerSnapshots:session.checkerSnapshots||[],generation:Number(session.generation||0),projectFingerprint:session.inventory?.fingerprint||null,
      result:session.result, scope:session.reviewedScope || session.scope,attachmentScope:session.attachmentScope||null, coverage,
      methods:[...new Set((session.criteria || []).map(item => item.method).filter(Boolean))],dynamicMethods:session.dynamicPlan?.methods||[],
      criteria:session.criteria || [],
      findings:session.findings || [], decisions:session.decisions || [],fixSpecifications:session.fixSpecificationSet?{setId:session.fixSpecificationSet.setId,state:session.fixSpecificationSet.state,acceptedSetHash:session.fixSpecificationSet.acceptedSetHash,consistencyEnabled:session.fixSpecificationSet.consistencyEnabled,documents:(session.fixSpecificationSet.order||[]).map(stepId=>({stepId,hash:session.fixSpecificationSet.units?.[stepId]?.acceptedRef?.hash||null}))}:null, changes:session.campaign?.mutations || quickChanges,
      recheck:session.recheck || null, commitResult:session.commitResult || null,concurrentChanges:session.campaign?.concurrentChanges||[],campaignConflicts:session.campaign?.conflicts||[],quickSeries:session.quickSeries?{totalPasses:session.quickSeries.totalPasses,completedPasses:session.quickSeries.completedPasses,state:session.quickSeries.state,stopReason:session.quickSeries.stopReason,evidenceAudit:false,passes:session.quickSeries.passes||[]}:null,semanticBranches:session.semanticBranches?{state:session.semanticBranches.state,summary:session.semanticBranches.summary,passesPerBranch:session.semanticBranches.passesPerBranch,branches:session.semanticBranches.branches||[],analysis:session.semanticBranches.analysis||null}:null,gaps, runtimeGaps:session.runtimeGaps || [],
      coverageGaps:(session.inventory?.entries||[]).filter(item=>["excluded","unsupported","unreadable"].includes(item.coverage)).map(item=>({path:item.path,kind:item.kind,coverage:item.coverage,reason:item.reason||item.error||null})),
      criterionGaps:(session.criteria||[]).filter(item=>["blocked","unverified","excluded"].includes(item.state)).map(item=>({checkerId:item.checkerId,criterionId:item.criterionId,state:item.state,reason:item.reason||item.blockedReason||null})),
      stepCheckGaps:(session.implementationPlan?.steps||[]).filter(item=>item.state==="unverified").map(item=>({stepId:item.stepId,title:item.title,reason:item.checkLoop?.reason||"local-check-unverified",checks:(item.checkLoop?.checks||[]).filter(check=>check.state==="unverified").map(check=>({checkId:check.checkId,criterion:check.criterion,reason:check.reason||null,notes:check.notes||null}))})),
      provenance:{quickOrigin:session.quickOrigin||null,conversationId:session.quickSeries?.conversationId||session.chatConversation?.conversationId||null,criteriaPlanHash:session.criteriaPlan?.hash||null,fixPlanHash:session.fixPlan?.hash||null,modelRuns:modelRunProvenance(session)},
      disclaimer:"Результат отражает только выполненные методы и охват; он не гарантирует абсолютную безопасность или отсутствие всех дефектов.",
      pinned:Boolean(session.report?.pinned),pinnedAt:session.report?.pinnedAt||null
    };
    return report;
  }

  exportJson(report) {
    const safe = redactedValue(report);
    return `${JSON.stringify(safe, null, 2)}\n`;
  }
}

class RetentionService {
  constructor({clock = () => Date.now(), rawDays = 30, structuredDays = 180} = {}) { this.clock = clock; this.rawMs = rawDays * 86400000; this.structuredMs = structuredDays * 86400000; }
  plan(session,{forceRaw=false}={}) {
    if (session.report?.pinned&&!forceRaw) return {deleteBlobs:[],deleteEvidence:false,deleteStructured:false};
    const reportedAt=session.report?.completedAt||session.completedAt||null,completedAt=reportedAt&&Date.parse(reportedAt)<=this.clock()?reportedAt:session.updatedAt||session.createdAt||null;
    if(!reportedAt&&!forceRaw)return {deleteBlobs:[],deleteEvidence:false,deleteStructured:false};
    const age = completedAt ? this.clock() - Date.parse(completedAt) : 0,deleteEvidence=forceRaw||age>=this.rawMs;
    const candidates=evidenceBlobHashes((session.evidence||[]).filter(item=>item.available!==false)),protectedHashes=evidenceBlobHashes({baseline:session.baseline,quickPassJournals:session.quickPassJournals||[session.quickPassJournal].filter(Boolean),campaign:session.campaign,commitResult:session.commitResult});
    for(const stepId of session.fixSpecificationSet?.order||[])for(const ref of [session.fixSpecificationSet.units?.[stepId]?.draftRef,session.fixSpecificationSet.units?.[stepId]?.acceptedRef])if(/^[a-f0-9]{64}$/u.test(String(ref?.hash||"")))protectedHashes.add(ref.hash);
    for(const ref of [session.fixSpecificationSet?.analysisRef,session.fixSpecificationSet?.setCheckRef])if(/^[a-f0-9]{64}$/u.test(String(ref?.hash||"")))protectedHashes.add(ref.hash);
    return {deleteBlobs:deleteEvidence?[...candidates].filter(hash=>!protectedHashes.has(hash)):[],deleteEvidence,deleteStructured:Boolean(completedAt)&&age>=this.structuredMs};
  }
  async apply({store, projectRoot, session, forceRaw=false}) {
    const plan=this.plan(session,{forceRaw});
    for(const hash of [...new Set(plan.deleteBlobs)])await store.deleteBlob(projectRoot,session.sessionId,hash);
    return plan;
  }
}

module.exports = {ProjectCheckReportService, RetentionService,evidenceBlobHashes,redactedValue,modelRunProvenance};
