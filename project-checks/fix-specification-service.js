"use strict";
const {decisionsForStep}=require("./campaign-prompt-context");
const {sessionInstructions,renderCheckInstruction}=require('./instruction-parts');

const crypto = require("node:crypto");
const {canonicalHash,stepExecutionAvailable} = require("./domain");

const PURPOSES = Object.freeze(["author", "check", "analyze", "edit", "set-check"]);
const SPEC_ROLE = Object.freeze({author:"fix-specification-author",check:"fix-specification-check",analyze:"fix-specification-analyze",edit:"fix-specification-edit","set-check":"fix-specification-set-check"});

const ISSUE = {type:"object",additionalProperties:false,properties:{stepIds:{type:"array",items:{type:"string"}},message:{type:"string"}},required:["stepIds","message"]};
const DOCUMENT = {type:"object",additionalProperties:false,properties:{stepId:{type:"string"},markdown:{type:"string"}},required:["stepId","markdown"]};
const OUTPUT_SCHEMAS = Object.freeze({
  author:{type:"object",additionalProperties:false,properties:{result:{type:"string",enum:["complete","blocked"]},markdown:{type:["string","null"]}},required:["result","markdown"]},
  check:{type:"object",additionalProperties:false,properties:{result:{type:"string",enum:["pass","revise","blocked"]},notes:{type:["string","null"]}},required:["result","notes"]},
  analyze:{type:"object",additionalProperties:false,properties:{result:{type:"string",enum:["complete","blocked"]},summary:{type:["string","null"]},issues:{type:["array","null"],items:ISSUE}},required:["result","summary","issues"]},
  edit:{type:"object",additionalProperties:false,properties:{result:{type:"string",enum:["complete","blocked"]},documents:{type:"array",items:DOCUMENT}},required:["result","documents"]},
  "set-check":{type:"object",additionalProperties:false,properties:{result:{type:"string",enum:["pass","revise","blocked"]},issues:{type:["array","null"],items:ISSUE},notes:{type:["string","null"]}},required:["result","issues","notes"]}
});

function specificationError(code,message){return Object.assign(new Error(message),{code});}
function stepsInPreparationOrder(steps){
  const byId=new Map(steps.map(step=>[step.stepId,step]));
  if(byId.size!==steps.length||steps.some(step=>!step.stepId))throw specificationError("INVALID_FIX_SPECIFICATION_STEPS","Fix specification steps require unique IDs.");
  const state=new Map(),result=[];
  const visit=step=>{const value=state.get(step.stepId);if(value===2)return;if(value===1)throw specificationError("INVALID_FIX_SPECIFICATION_DEPENDENCY","Fix plan dependencies contain a cycle.");state.set(step.stepId,1);for(const id of step.dependencies||[]){const dependency=byId.get(id);if(!dependency)throw specificationError("INVALID_FIX_SPECIFICATION_DEPENDENCY","Fix plan references an unknown dependency.");visit(dependency);}state.set(step.stepId,2);result.push(step.stepId);};
  for(const step of steps)visit(step);
  return result;
}
function issueTargets(issues,known){
  if(issues==null)return [];
  if(!Array.isArray(issues))throw specificationError("INVALID_FIX_SPECIFICATION_RESULT","Issues must be a list.");
  return issues.map(item=>{
    const stepIds=[...new Set((item?.stepIds||[]).map(String))],message=String(item?.message||"").trim();
    if(!stepIds.length||!message||stepIds.some(id=>!known.has(id)))throw specificationError("INVALID_FIX_SPECIFICATION_RESULT","Issue must identify known steps and contain an explanation.");
    return {stepIds,message};
  });
}
function acceptedSetHash(set){return canonicalHash(set.order.map(stepId=>({stepId,hash:set.units[stepId]?.acceptedRef?.hash||null})));}
function stepAssignment(session,step){
  return {
    brief:session.checkBrief?.markdown||session.instruction||"",protectedPaths:[...new Set(session.setup?.protectedPaths||[])].sort(),
    title:step.title||"",description:step.description||"",findingIds:[...new Set(step.findingIds||[])].sort(),
    dependencies:[...new Set(step.dependencies||[])].sort(),writeSet:[...new Set(step.writeSet||[])].sort(),
    checks:(step.checks||[]).map(item=>({criterion:item.criterion,method:item.method})),
    decisions:decisionsForStep(session,step).map(item=>({text:item.text,option:item.option}))
  };
}
function currentStepId(set){return set.order[set.cursor]||null;}
function currentOperation(set){
  if(!set||set.state!=="preparing"||!PURPOSES.includes(set.purpose))return null;
  const stepId=["author","check"].includes(set.purpose)?currentStepId(set):null;
  const inputHash=canonicalHash({setId:set.setId,basis:set.basis,purpose:set.purpose,stepId,revision:set.revision,order:set.order,units:set.order.map(id=>({id,draft:set.units[id].draftRef?.hash||null,accepted:set.units[id].acceptedRef?.hash||null})),issues:set.issues||[]});
  return {kind:"fix-specifications",purpose:set.purpose,stepId,setId:set.setId,inputHash,operationId:`fix-spec-${set.setId}-${set.revision}-${set.purpose}-${stepId||"set"}`,stage:"queued"};
}

class FixSpecificationService {
  constructor({store,adapter=null,clock=()=>new Date().toISOString()}={}){this.store=store;this.adapter=adapter;this.clock=clock;}
  setAdapter(adapter){this.adapter=adapter;}
  create(session,{codeFingerprint=null}={}){
    const steps=session.implementationPlan?.steps||[];
    if(!steps.length||session.fixPlan?.state!=="reviewed")throw specificationError("FIX_SPECIFICATION_PLAN_REQUIRED","A reviewed fix plan is required.");
    const order=stepsInPreparationOrder(steps),basis={planHash:session.fixPlan.hash,reviewedScopeHash:session.reviewedScope?.hash||null,briefHash:session.checkBrief?.hash||null,setupHash:session.checkSetup?.hash||null,reviewHash:session.findingReviewSnapshot?.hash||null,decisionHash:canonicalHash(session.decisions||[]),codeFingerprint:codeFingerprint||session.inventory?.fingerprint||null};
    const set={setId:crypto.randomUUID(),revision:1,state:"preparing",purpose:"author",cursor:0,order,units:Object.fromEntries(order.map(stepId=>[stepId,{state:"pending",assignment:stepAssignment(session,steps.find(step=>step.stepId===stepId)),draftRef:null,acceptedRef:null,checkRef:null,authorAttempts:0}])),basis,consistencyEnabled:session.setup?.specConsistencyEnabled===true&&order.length>1,analysisRef:null,setCheckRef:null,issues:[],editAttempts:0,acceptedSetHash:null,createdAt:this.clock()};
    const previous=session.fixSpecificationSet,changed=new Set();
    for(const stepId of order){
      const unit=previous?.units?.[stepId],step=steps.find(item=>item.stepId===stepId);
      const reusable=unit?.state==="accepted"&&unit.acceptedRef?.hash&&unit.checkRef?.hash===unit.acceptedRef.hash&&unit.assignment&&JSON.stringify(unit.assignment)===JSON.stringify(set.units[stepId].assignment)&&!(step.dependencies||[]).some(id=>changed.has(id));
      if(reusable)set.units[stepId]=structuredClone(unit);else changed.add(stepId);
    }
    while(set.cursor<order.length&&set.units[order[set.cursor]].state==="accepted")set.cursor++;
    if(set.cursor===order.length){
      const hash=acceptedSetHash(set);
      if(set.consistencyEnabled&&(!previous?.setCheckRef?.hash||previous.acceptedSetHash!==hash))set.purpose="analyze";
      else{set.state="ready";set.purpose=null;set.acceptedSetHash=hash;set.setCheckRef=previous?.setCheckRef||null;}
    }
    return set;
  }
  assertReady(session){
    if(Number(session.fixSpecificationVersion||0)!==1)return;
    const set=session.fixSpecificationSet,steps=session.implementationPlan?.steps||[];
    if(!steps.length||!set||set.state!=="ready"||!Array.isArray(set.order)||!set.units||set.order.length!==steps.length||new Set(set.order).size!==steps.length||set.consistencyEnabled&&!set.setCheckRef?.hash)throw specificationError("FIX_SPECIFICATIONS_NOT_READY","The current fix specifications are not accepted for this plan.");
    for(const id of set.order){
      const unit=set.units[id],step=steps.find(item=>item.stepId===id);
      if(!step||unit?.state!=="accepted"||!unit.acceptedRef?.hash||unit.checkRef?.hash!==unit.acceptedRef.hash)throw specificationError("FIX_SPECIFICATIONS_NOT_READY","A step has no accepted checked document.");
      // Old saved sets have no assignment snapshot: keep their existing binding;
      // do not manufacture proof that a legacy document covers a changed plan.
      const unchanged=unit.assignment?JSON.stringify(unit.assignment)===JSON.stringify(stepAssignment(session,step)):set.basis?.planHash===session.fixPlan?.hash&&set.basis?.reviewedScopeHash===session.reviewedScope?.hash;
      if(!unchanged)throw specificationError("FIX_SPECIFICATIONS_NOT_READY",`The assignment of step ${id} changed; update its specification.`);
    }
  }
  async prepare(session,projectRoot,pending){
    if(!this.adapter?.runTurn)throw specificationError("FIX_SPECIFICATION_ADAPTER_UNAVAILABLE","Fix specification model adapter is unavailable.");
    const set=session.fixSpecificationSet,step=(session.implementationPlan?.steps||[]).find(item=>item.stepId===pending.stepId),known=new Set(set.order),refs=[];
    for(const stepId of set.order){const unit=set.units[stepId],ref=unit.acceptedRef||(["author","check","set-check","edit"].includes(pending.purpose)?unit.draftRef:null);if(ref?.hash&&(["analyze","edit","set-check"].includes(pending.purpose)||stepId===pending.stepId||["author","check"].includes(pending.purpose)&&unit.acceptedRef)){refs.push({stepId,hash:ref.hash,markdown:(await this.store.readBlob(projectRoot,session.sessionId,ref.hash)).toString("utf8")});}}
    const document=pending.stepId?refs.find(item=>item.stepId===pending.stepId):null,previous=refs.filter(item=>item.stepId!==pending.stepId),assignment={basis:set.basis,step:step||null,decisions:step?decisionsForStep(session,step):(session.decisions||[]),steps:(session.implementationPlan?.steps||[]).map(item=>({stepId:item.stepId,title:item.title,description:item.description,dependencies:item.dependencies,writeSet:item.writeSet,checks:item.checks})),issues:set.issues,checkerNotes:pending.stepId?set.units[pending.stepId]?.notes||null:null,acceptedPrevious:previous.map(({stepId,hash,markdown})=>({stepId,hash,markdown})),document:document||null};
    const markdowns=[...previous,...(document?[document]:[])];
    const part=sessionInstructions(session);
    const instruction=renderCheckInstruction(part,'specificationAssignment',{
      purpose:pending.purpose,operationId:pending.operationId,assignment:JSON.stringify(assignment)
    });
    const title=renderCheckInstruction(part,'specificationTitle',{purpose:pending.purpose,suffix:step?` · ${step.title}`:''});
    const attachments=markdowns.map(item=>({name:`SPEC-${item.stepId}.md`,sourcePath:this.store.paths(projectRoot,session.sessionId).blobs+require("node:path").sep+item.hash}));
    const relevantPaths=[...new Set(pending.stepId?
      [...(step?.writeSet||[]),...(step?.resourceSet||[]),...(step?.checks||[]).flatMap(item=>item.resourceSet||[]),
        ...(step?.dependencies||[]).flatMap(id=>(session.implementationPlan?.steps||[]).find(item=>item.stepId===id)?.writeSet||[])]:
      (session.implementationPlan?.steps||[]).flatMap(item=>item.writeSet||[]))];
    const response=await this.adapter.runTurn({deliveryRole:SPEC_ROLE[pending.purpose],assignmentId:pending.operationId,sessionId:session.sessionId,title,projectRoot,instruction,outputSchema:OUTPUT_SCHEMAS[pending.purpose],attachments,receiptAttachments:attachments,allowedPaths:relevantPaths.filter(value=>!set.order.some(id=>{const planned=(session.implementationPlan?.steps||[]).find(item=>item.stepId===id);return planned?.expectedHashes?.[value]===null;}))});
    if(!response?.threadId||!response?.turnId||!response.output)throw specificationError("INVALID_FIX_SPECIFICATION_RESULT","Fix specification role returned no complete model turn.");
    return {response,known};
  }
  async apply(session,projectRoot,pending,output,receipt){
    const set=structuredClone(session.fixSpecificationSet),unit=pending.stepId?set.units[pending.stepId]:null,known=new Set(set.order),result=String(output.result||"");
    if(!OUTPUT_SCHEMAS[pending.purpose].properties.result.enum.includes(result))throw specificationError("INVALID_FIX_SPECIFICATION_RESULT","Unknown fix specification result.");
    if(result==="blocked"){
      set.state="attention";set.blockedReason=String(output.notes||output.summary||unit?.notes||"Нужен разбор спецификации.");
    }else if(pending.purpose==="author"){
      const markdown=String(output.markdown||"");if(result!=="complete"||!markdown.trim())throw specificationError("INVALID_FIX_SPECIFICATION_RESULT","Author did not return Markdown.");
      const blob=await this.store.putBlob(projectRoot,session.sessionId,markdown);unit.draftRef={hash:blob.hash,at:this.clock(),receipt};unit.acceptedRef=null;unit.state="checking";unit.authorAttempts+=1;set.purpose="check";
    }else if(pending.purpose==="check"){
      const notes=String(output.notes||"").trim();if(result==="revise"&&!notes)throw specificationError("INVALID_FIX_SPECIFICATION_RESULT","A revision verdict requires concrete checker notes.");
      if(result==="pass"){unit.acceptedRef=unit.draftRef;unit.checkRef={hash:unit.draftRef.hash,receipt};unit.state="accepted";set.cursor+=1;while(set.cursor<set.order.length&&set.units[set.order[set.cursor]].state==="accepted")set.cursor++;set.purpose=set.cursor<set.order.length?"author":set.consistencyEnabled?"analyze":null;if(!set.purpose){set.state="ready";set.acceptedSetHash=acceptedSetHash(set);}}
      else{unit.notes=notes;set.purpose="author";}
    }else if(pending.purpose==="analyze"){
      if(result!=="complete")throw specificationError("INVALID_FIX_SPECIFICATION_RESULT","Analyzer did not complete.");
      const issues=issueTargets(output.issues,known),blob=await this.store.putBlob(projectRoot,session.sessionId,JSON.stringify({summary:output.summary,issues}));set.analysisRef={hash:blob.hash,receipt};set.issues=issues;set.purpose=issues.length?"edit":"set-check";
    }else if(pending.purpose==="edit"){
      if(result!=="complete"||!Array.isArray(output.documents))throw specificationError("INVALID_FIX_SPECIFICATION_RESULT","Editor did not return documents.");
      const targets=new Set(set.issues.flatMap(item=>item.stepIds)),seen=new Set(),documents=[];
      for(const value of output.documents){const stepId=String(value.stepId||""),markdown=String(value.markdown||"");if(!targets.has(stepId)||seen.has(stepId)||!markdown.trim()||session.implementationPlan?.steps?.some(step=>step.stepId===stepId&&stepExecutionAvailable(step)))throw specificationError("INVALID_FIX_SPECIFICATION_RESULT","Editor returned a duplicate, empty or unrelated document.");seen.add(stepId);documents.push({stepId,blob:await this.store.putBlob(projectRoot,session.sessionId,markdown)});}
      if(seen.size!==targets.size)throw specificationError("INVALID_FIX_SPECIFICATION_RESULT","Editor omitted a target document.");
      for(const {stepId,blob} of documents){const target=set.units[stepId];target.draftRef={hash:blob.hash,at:this.clock(),receipt};target.acceptedRef=null;target.state="checking";}
      set.editAttempts+=1;set.purpose="set-check";
    }else if(pending.purpose==="set-check"){
      const issues=issueTargets(output.issues,known);if(result==="pass"&&issues.length||result==="revise"&&!issues.length)throw specificationError("INVALID_FIX_SPECIFICATION_RESULT","Set checker result and issues disagree.");
      if(result==="pass"){for(const stepId of set.order){const target=set.units[stepId];if(!target.acceptedRef){target.acceptedRef=target.draftRef;target.checkRef={hash:target.draftRef.hash,receipt};target.state="accepted";}}const setHash=acceptedSetHash(set),blob=await this.store.putBlob(projectRoot,session.sessionId,JSON.stringify({result:"pass",acceptedSetHash:setHash,receipt}));set.setCheckRef={hash:blob.hash,receipt};set.state="ready";set.purpose=null;set.acceptedSetHash=setHash;set.issues=[];}
      else{set.issues=issues;set.purpose="edit";}
    }
    set.revision+=1;set.updatedAt=this.clock();return set;
  }
}

module.exports={FixSpecificationService,OUTPUT_SCHEMAS,SPEC_ROLE,stepsInPreparationOrder,currentOperation,acceptedSetHash,stepAssignment};
