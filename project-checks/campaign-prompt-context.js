"use strict";

function text(value) {return String(value??"");}

function compactAnchor(anchor = {}) {
  return {
    kind:text(anchor.kind),path:anchor.path?text(anchor.path):null,
    symbolId:anchor.symbolId?text(anchor.symbolId):null,line:Number.isInteger(anchor.line)?anchor.line:null,
    start:Number.isInteger(anchor.start)?anchor.start:null,end:Number.isInteger(anchor.end)?anchor.end:null,
    fileHash:anchor.fileHash?text(anchor.fileHash):null,state:anchor.state?text(anchor.state):null
  };
}

function compactEvidence(item = {}) {
  return {
    evidenceId:text(item.evidenceId),type:text(item.type),method:item.method?text(item.method):null,
    path:item.path?text(item.path):null,line:Number.isInteger(item.line)?item.line:null,
    excerpt:item.excerpt?text(item.excerpt):null,fileHash:item.fileHash?text(item.fileHash):null,
    state:item.state?text(item.state):null,summary:item.summary?text(item.summary):null
  };
}

function findingsForStep(session = {}, step = {}) {
  const selected=new Set((step.findingIds||[]).map(String)),evidenceById=new Map((session.evidence||[]).map(item=>[String(item.evidenceId),item]));
  return (session.findings||[]).filter(item=>selected.has(String(item.findingId))).map(item=>({
    findingId:text(item.findingId),checkerId:text(item.checkerId),criterionId:text(item.criterionId),
    claim:text(item.claim),severity:item.severity==null?null:text(item.severity),confidence:item.confidence==null?null:text(item.confidence),
    confirmation:item.confirmation==null?null:text(item.confirmation),anchors:(item.anchors||[]).map(compactAnchor),
    evidence:(item.evidenceIds||[]).map(id=>evidenceById.get(String(id))).filter(Boolean).map(compactEvidence)
  }));
}

function decisionsForStep(session = {}, step = {}) {
  const ids=new Set([...(step.decisionIds||[]),...(step.decisionId?[step.decisionId]:[])].map(String));
  const groups=new Set([...(step.groupIds||[]),...(step.groupId?[step.groupId]:[])].map(String));
  return (session.decisions||[]).filter(item=>ids.has(String(item.decisionId))||groups.has(String(item.groupId)))
    .map(decision=>{
      const option=decision.option||(session.fixAnalysis?.groups||[]).find(group=>group.groupId===decision.groupId)?.analysis?.options?.find(item=>item.optionId===decision.optionId);
      return {decisionId:text(decision.decisionId),groupId:text(decision.groupId),optionId:decision.optionId?text(decision.optionId):null,option:option?{title:String(option.title??""),description:String(option.description??"")}:null,text:String(decision.text??""),author:text(decision.author)};
    });
}

function buildExecutionPromptContext(session = {}, step = {}, allowedPaths = []) {
  const decisions=decisionsForStep(session,step);
  return {
    sessionId:text(session.sessionId),generation:Number(session.generation||0),
    reviewedScopeHash:session.reviewedScope?.hash||null,fixPlanHash:session.fixPlan?.hash||null,
    step:{stepId:text(step.stepId),groupId:step.groupId?text(step.groupId):null,title:text(step.title),description:text(step.description),risk:text(step.risk),rollbackUnit:text(step.rollbackUnit),attempt:Number(step.attempt||0),allowedPaths:[...new Set(allowedPaths.map(String))],expectedHashes:{...(step.expectedHashes||{})},checks:(step.checks||[]).map(item=>({checkId:text(item.checkId),criterion:text(item.criterion),method:text(item.method)}))},
    decision:decisions.length===1?decisions[0]:null,decisions,findings:findingsForStep(session,step)
  };
}

function buildStepCheckPromptContext(session = {}, step = {}, check = {}, execution = {}) {
  const dependencies=new Set((step.dependencies||[]).map(String));
  const relatedSteps=(session.implementationPlan?.steps||[]).filter(item=>dependencies.has(String(item.stepId))&&item.stepId!==step.stepId).map(item=>({
    stepId:text(item.stepId),title:text(item.title),state:text(item.state),
    specificationHash:session.fixSpecificationSet?.units?.[item.stepId]?.acceptedRef?.hash||null,
    checkStatus:item.checkLoop?.status||null,
    checks:(item.checkLoop?.checks||[]).map(result=>({checkId:text(result.checkId),criterion:text(result.criterion),state:text(result.state),reason:result.reason||null,evidence:(result.evidence||[]).map(e=>({type:text(e.type),threadId:e.threadId||null,turnId:e.turnId||null,result:e.result||null}))}))
  }));
  return {
    sessionId:text(session.sessionId),generation:Number(session.generation||0),
    step:{stepId:text(step.stepId),title:text(step.title),description:text(step.description),attempt:Number(step.attempt||0),writeSet:(step.writeSet||[]).map(String),resourceSet:(step.resourceSet||[]).map(value=>text(value))},
    check:{checkId:text(check.checkId),criterion:text(check.criterion),method:text(check.method)},
    execution:{workspaceRestricted:execution.workspaceRestricted===true,mutations:(execution.mutations||[]).map(item=>typeof item==="string"?{path:item}:{path:text(item.path),kind:item.kind?text(item.kind):null,beforeHash:item.beforeHash||null,afterHash:item.afterHash||null})},
    findings:findingsForStep(session,step),decisions:decisionsForStep(session,step),relatedSteps
  };
}

function stepCheckReadPaths(session={},step={},check={}){
  const resources=[...(check.resourceSet||[]),...(step.resourceSet||[])];
  // A missing read list is not a request to compare the whole project with
  // only the single writable file attached. Use the already reviewed scope.
  const readable=resources.length?resources:(session.reviewedScope?.paths||session.inventory?.reviewedPaths||[]);
  return [...new Set([...readable,...(step.writeSet||[])].map(String))];
}

module.exports={buildExecutionPromptContext,buildStepCheckPromptContext,decisionsForStep,stepCheckReadPaths};
