"use strict";

const fs=require("fs/promises");
const path=require("path");
const crypto=require("crypto");
const {hashProjectDocument,techManifestIndex,validateProjectDocument}=require("./strict-json-documents");
const {writeAtomic}=require("../idea-architect/atomic-store");

function acceptanceError(message,code="PROJECT_DOCUMENT_ACCEPTANCE_INVALID"){const error=new Error(message);error.code=code;return error;}
function sha256(value){return `sha256:${crypto.createHash("sha256").update(value,"utf8").digest("hex")}`;}
function documentFileState(body,previous){return body==null||!String(body).trim()?"EMPTY":body===previous?"UNCHANGED":"CHANGED";}
function stableId(prefix,value){return `${prefix}-${crypto.createHash("sha256").update(value,"utf8").digest("hex").slice(0,40)}`;}
function targetInside(root,relative){const target=path.resolve(root,...relative.split("/")),back=path.relative(root,target);if(!back||back.startsWith("..")||path.isAbsolute(back))throw acceptanceError("Project document path escaped its workspace.");return target;}
async function readJson(file){let value;try{value=JSON.parse(await fs.readFile(file,"utf8"));}catch(error){throw acceptanceError(`Cannot read accepted project document ${file}.`,"PROJECT_ACCEPTED_DOCUMENT_MISSING");}return value;}
async function markdownFiles(root,current=""){
  const directory=targetInside(root,current||"thinker/final/TECH"),entries=await fs.readdir(directory,{withFileTypes:true}).catch(error=>{throw acceptanceError("Accepted TECH directory is missing.","PROJECT_ACCEPTED_DOCUMENT_MISSING");}),result=[];
  for(const entry of entries){const relative=path.posix.join(current||"thinker/final/TECH",entry.name);if(entry.isDirectory())result.push(...await markdownFiles(root,relative));else if(entry.isFile()&&entry.name.toLowerCase().endsWith(".md"))result.push(relative);}
  return result.sort();
}
async function buildTech(root,revision,at){
  const documents=[];
  for(const relative of await markdownFiles(root)){const body=await fs.readFile(targetInside(root,relative),"utf8"),headings=body.split(/\r?\n/u).map(line=>/^#{1,6}\s+(.+?)\s*$/u.exec(line)?.[1]?.trim()).filter(Boolean);if(!headings.length)throw acceptanceError(`${relative} has no Markdown headings.`);documents.push({path:relative,headings:[...new Set(headings)],hash:sha256(body)});}
  if(!documents.length)throw acceptanceError("Accepted TECH contains no Markdown documents.");
  return {schemaVersion:"TechManifest.v1",revision,documents,createdAt:at};
}
function operation(runId,kind,revision){return `accept-${kind}-${stableId("r",`${runId}:${revision}`).slice(2)}`;}
function basis(state,taskHash,at,extra={}){return {basisRevision:(state.executionBasis?.basisRevision||0)+1,transferRevision:state.transferRevision,route:state.route,taskSnapshotHash:taskHash,baselineRevision:state.baselineRef.revision,...extra,createdAt:at};}

class ProjectDocumentAcceptor{
  constructor({documentRootProvider,now=()=>new Date().toISOString()}={}){if(typeof documentRootProvider!=="function")throw acceptanceError("documentRootProvider is required.");this.documentRootProvider=documentRootProvider;this.now=now;}
  async authoringRoot(projectId,runId,workItemId,attemptNo){
    const clean=value=>{const text=String(value||"");if(!/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/u.test(text))throw acceptanceError("Authoring transaction identity is invalid.");return text;};
    if(!Number.isSafeInteger(attemptNo)||attemptNo<1)throw acceptanceError("Authoring transaction attempt is invalid.");
    const short=value=>crypto.createHash("sha256").update(clean(value),"utf8").digest("hex").slice(0,12);
    return path.join(await this.documentRootProvider(projectId),"tx",short(runId),short(workItemId),"working");
  }
  async publishThinkerTarget({runtime,state,item}={}){
    const staging=await this.authoringRoot(state.projectId,state.runId,item.workItemId,item.attemptNo),root=await this.documentRootProvider(state.projectId),targetRef=String(item.targetRef||"");
    const publishDraft=async relative=>{const staged=targetInside(staging,relative),body=await fs.readFile(staged,"utf8").catch(error=>error?.code==="ENOENT"?null:Promise.reject(error)),previous=await fs.readFile(targetInside(root,relative),"utf8").catch(error=>error?.code==="ENOENT"?null:Promise.reject(error));if(body!==null)await writeAtomic(targetInside(root,relative),body);return {relativePath:relative,available:body!==null,fileState:documentFileState(body,previous)};};
    if(state.stage==="PLAN"){
      const planRelative="thinker/plan/PLAN.json";
      if(/#plan-map$/u.test(targetRef))return publishDraft(planRelative);
      const match=/#plan-group=([^#&]+)$/u.exec(targetRef);if(!match)throw acceptanceError("Thinker PLAN target is invalid.","PROJECT_DOCUMENT_INVALID");
      let relative;try{relative=decodeURIComponent(match[1]);}catch(_){throw acceptanceError("PLAN group targetRef is malformed.","PROJECT_DOCUMENT_INVALID");}
      return publishDraft(`thinker/plan/${relative}`);
    }
    if(state.stage==="TECH"&&/#verification-plan$/u.test(targetRef)){
      return publishDraft("thinker/VERIFICATION_PLAN.json");
    }
    if(state.stage==="TECH"){
      const files=await markdownFiles(staging).catch(error=>error?.code==="PROJECT_ACCEPTED_DOCUMENT_MISSING"?[]:Promise.reject(error));
      let changed=false,nonempty=false;
      for(const relative of files){const content=await fs.readFile(targetInside(staging,relative),"utf8"),previous=await fs.readFile(targetInside(root,relative),"utf8").catch(error=>error?.code==="ENOENT"?null:Promise.reject(error));if(content.trim()){nonempty=true;if(content!==previous)changed=true;}await writeAtomic(targetInside(root,relative),content);}
      return {relativePaths:files,fileState:nonempty?changed?"CHANGED":"UNCHANGED":"EMPTY"};
    }
    return null;
  }
  async publishSpecificationTarget({runtime,state,item,turnId=null}={}){
    const context=item?.specificationContext;if(!context||!runtime||typeof runtime.commitWorkflowArtifact!=="function")throw acceptanceError("Specification artifact publication is not configured.");
    const specificationSet=state?.specificationSet;
    if(!specificationSet||specificationSet.epoch!==context.epoch)throw acceptanceError("Specification output belongs to a stale or missing specification set.","PROJECT_DOCUMENT_INVALID");
    const expectedUnitIds=Object.keys(specificationSet.units||{}),expectedUnitIdSet=new Set(expectedUnitIds);
    const staging=await this.authoringRoot(state.projectId,state.runId,item.workItemId,item.attemptNo),safe=value=>String(value||"").replace(/[^A-Za-z0-9_-]/gu,"_"),purpose=context.purpose;
    const file=purpose==="ANALYZE"?"SPEC_ANALYSIS.json":purpose==="EDIT"?"SPECIFICATIONS.json":"SPECIFICATION.md";
    let serialized;try{serialized=await fs.readFile(targetInside(staging,`specifications/${file}`),"utf8");}catch(error){if(error?.code!=="ENOENT")throw error;serialized="";}
    if(purpose==="ANALYZE"){
      let value;try{value=JSON.parse(serialized);}catch{throw acceptanceError("SPEC_ANALYSIS.json is not valid JSON.","PROJECT_DOCUMENT_INVALID");}
      if(!value||!Array.isArray(value.findings))throw acceptanceError("SPEC_ANALYSIS.json needs findings[].","PROJECT_DOCUMENT_INVALID");
      for(const finding of value.findings){
        if(!finding||Object.keys(finding).sort().join(",")!=="correction,problem,specifications"||!Array.isArray(finding.specifications)||!finding.specifications.length||typeof finding.problem!=="string"||!finding.problem.trim()||typeof finding.correction!=="string"||!finding.correction.trim())throw acceptanceError("SPEC_ANALYSIS finding is malformed.","PROJECT_DOCUMENT_INVALID");
        if(new Set(finding.specifications).size!==finding.specifications.length||finding.specifications.some(unitId=>typeof unitId!=="string"||!expectedUnitIdSet.has(unitId)))throw acceptanceError("SPEC_ANALYSIS finding references an unknown or duplicate specification unit.","PROJECT_DOCUMENT_INVALID");
      }
      serialized=`${JSON.stringify(value,null,2)}\n`;
    }
    if(purpose==="EDIT"){
      let value;try{value=JSON.parse(serialized);}catch{throw acceptanceError("SPECIFICATIONS.json is not valid JSON.","PROJECT_DOCUMENT_INVALID");}
      if(!value||!Array.isArray(value.specifications)||!value.specifications.length)throw acceptanceError("SPECIFICATIONS.json needs specifications[].","PROJECT_DOCUMENT_INVALID");
      const receivedUnitIds=value.specifications.map(entry=>entry?.unitId);
      if(new Set(receivedUnitIds).size!==receivedUnitIds.length||receivedUnitIds.some(unitId=>!expectedUnitIdSet.has(unitId)))throw acceptanceError("SPECIFICATIONS.json contains an unknown or duplicate specification unit.","PROJECT_DOCUMENT_INVALID");
      const analysisReference=context.inputRefs?.find(reference=>reference===specificationSet.analysisRef)||specificationSet.analysisRef;
      if(!analysisReference)throw acceptanceError("Specification editor has no accepted analysis revision.","PROJECT_DOCUMENT_INVALID");
      const analysis=JSON.parse((await runtime.readDocumentReference(analysisReference)).artifact.serialized),requiredUnitIds=new Set((analysis.findings||[]).flatMap(finding=>finding.specifications||[]));
      if(!requiredUnitIds.size)throw acceptanceError("SPEC analysis has no units to edit.","PROJECT_DOCUMENT_INVALID");
      const receipts=[];
      for(const entry of value.specifications){if(!entry||typeof entry.unitId!=="string"||!entry.unitId||typeof entry.markdown!=="string")throw acceptanceError("SPECIFICATIONS entry is malformed.","PROJECT_DOCUMENT_INVALID");const unitSerialized=entry.markdown.endsWith("\n")?entry.markdown:`${entry.markdown}\n`,unitId=safe(entry.unitId),operationId=`spec-${safe(state.runId)}-${context.epoch}-edit-${unitId}-t${safe(turnId||String(item.attemptNo))}`,priorRef=specificationSet.units[entry.unitId]?.draftRef,prior=priorRef?await runtime.readDocumentReference(priorRef).then(value=>value.artifact.serialized):null;receipts.push({...await runtime.commitWorkflowArtifact({operationId,document:{documentKind:"EXECUTION_SPECIFICATION",revision:item.attemptNo,bodyHash:sha256(unitSerialized),serialized:unitSerialized,metadata:{projectId:state.projectId,runId:state.runId,epoch:context.epoch,purpose,unitId:entry.unitId}}}),unitId:entry.unitId,fileState:documentFileState(unitSerialized,prior)});}
      receipts.fileState=receipts.some(item=>item.fileState==="CHANGED")?"CHANGED":receipts.some(item=>item.fileState==="UNCHANGED")?"UNCHANGED":"EMPTY";
      return receipts;
    }
    const bodyHash=sha256(serialized),operationId=`spec-${safe(state.runId)}-${context.epoch}-${purpose.toLowerCase()}-${safe(context.unitId||"set")}-t${safe(turnId||String(item.attemptNo))}`;
    const priorRef=purpose==="ANALYZE"?specificationSet.analysisRef:specificationSet.units[context.unitId]?.draftRef,prior=priorRef?await runtime.readDocumentReference(priorRef).then(value=>value.artifact.serialized):null,committed=await runtime.commitWorkflowArtifact({operationId,document:{documentKind:purpose==="ANALYZE"?"SPEC_ANALYSIS":"EXECUTION_SPECIFICATION",revision:item.attemptNo,bodyHash,serialized,metadata:{projectId:state.projectId,runId:state.runId,epoch:context.epoch,purpose,...(context.unitId?{unitId:context.unitId}:{})}}});
    return {...committed,fileState:documentFileState(serialized,prior)};
  }
  async planTargets(projectId){
    const root=await this.documentRootProvider(projectId),plan=validateProjectDocument("PLAN_MAP",await readJson(targetInside(root,"thinker/plan/PLAN.json")));
    return plan.groups.map(group=>group.file);
  }
  async validatePlanTarget({runtime,state,item}={}){
    const targetRef=String(item?.targetRef||"");if(state?.stage!=="PLAN")return null;
    const root=await this.documentRootProvider(state.projectId),plan=validateProjectDocument("PLAN_MAP",await readJson(targetInside(root,"thinker/plan/PLAN.json")));
    if(/#plan-map$/u.test(targetRef))return {kind:"PLAN_MAP",value:plan};
    if(/#plan-whole$/u.test(targetRef)){
      const techRevision=await runtime.readDocumentReference(state.documentRefs.techManifest),acceptedTech=techManifestIndex(JSON.parse(techRevision.artifact.serialized));
      for(const group of plan.groups)validateProjectDocument("PLAN_GROUP",await readJson(targetInside(root,`thinker/plan/${group.file}`)),{acceptedTech});
      return {kind:"PLAN_PACKAGE",value:plan};
    }
    const match=/#plan-group=([^#&]+)$/u.exec(targetRef);if(!match)return null;
    let relative;try{relative=decodeURIComponent(match[1]);}catch(_){throw acceptanceError("PLAN group targetRef is malformed.","PROJECT_DOCUMENT_INVALID");}
    const mapEntry=plan.groups.find(group=>group.file===relative);if(!mapEntry)throw acceptanceError(`PLAN group ${relative} is not declared by PLAN.json.`,"PROJECT_DOCUMENT_INVALID");
    const techRevision=await runtime.readDocumentReference(state.documentRefs.techManifest),acceptedTech=techManifestIndex(JSON.parse(techRevision.artifact.serialized));
    const value=validateProjectDocument("PLAN_GROUP",await readJson(targetInside(root,`thinker/plan/${relative}`)),{acceptedTech});
    return {kind:"PLAN_GROUP",relativePath:relative,value};
  }
  async validateTechTarget({state}={}){
    const root=await this.documentRootProvider(state.projectId);
    return buildTech(root,1,this.now());
  }
  async validateVerificationPlanTarget({runtime,state}={}){
    const root=await this.documentRootProvider(state.projectId);
    const tech=state.acceptedInputSet?.hasTech&&state.documentRefs.techManifest
      ? JSON.parse((await runtime.readDocumentReference(state.documentRefs.techManifest)).artifact.serialized)
      : await buildTech(root,1,this.now());
    return validateProjectDocument("VERIFICATION_PLAN",await readJson(targetInside(root,"thinker/VERIFICATION_PLAN.json")),{acceptedTech:techManifestIndex(tech)});
  }
  async accept({runtime,state,item=null}){
    if(!runtime||typeof runtime.readDocumentReference!=="function")throw acceptanceError("ProjectRuntime document reader is required.");
    const acceptedVerificationTarget=state.documentRefs.techManifest?`${state.documentRefs.techManifest}#verification-plan`:null;
    if(state.stage==="TECH"&&state.acceptedInputSet?.hasTech&&item?.targetRef===acceptedVerificationTarget)return this.#acceptedVerification(runtime,state);
    if(state.stage==="TECH")return this.#tech(runtime,state,item);
    if(state.stage==="PLAN"&&(item===null||/#plan-whole$/u.test(item?.targetRef||"")))return this.#plan(runtime,state);
    return state;
  }
  async #acceptedVerification(runtime,state){
    const root=await this.documentRootProvider(state.projectId),at=this.now();
    const techRevision=await runtime.readDocumentReference(state.documentRefs.techManifest),tech=JSON.parse(techRevision.artifact.serialized),acceptedTech=techManifestIndex(tech);
    const previous=state.documentRefs.verificationPlan?await runtime.readDocumentReference(state.documentRefs.verificationPlan):null,currentRevision=previous?.receipt?.revision||0,nextRevision=currentRevision+1;
    const relative="thinker/VERIFICATION_PLAN.json",value=validateProjectDocument("VERIFICATION_PLAN",await readJson(targetInside(root,relative)),{acceptedTech}),verificationPlanHash=hashProjectDocument("VERIFICATION_PLAN",value,{acceptedTech});
    const nextStage=state.settingsSnapshot.planningMode==="generate"?"PLAN":"EXECUTION";
    let executionBasis;
    if(nextStage==="EXECUTION"){
      const task=await runtime.readDocumentReference(state.documentRefs.taskSnapshot),extra={techManifestHash:techRevision.receipt.bodyHash,verificationPlanHash};
      if(state.documentRefs.planManifest){
        const planRevision=await runtime.readDocumentReference(state.documentRefs.planManifest);
        extra.planManifestHash=planRevision.receipt.bodyHash;
        if(state.acceptedInputSet?.orderedStepIds?.length)extra.planStepIds=[...state.acceptedInputSet.orderedStepIds];
      }
      executionBasis=basis(state,task.receipt.bodyHash,at,extra);
    }
    const committed=await runtime.writeVerificationPlan({kind:"VERIFICATION_PLAN",relativePath:relative,value,authority:"model",expectedRevision:currentRevision,currentRevision,acceptedTech},{crossStore:{operationId:operation(state.runId,"verification",nextRevision),runId:state.runId,expectedStateRevision:state.stateRevision,command:{type:"ACTIVATE_DOCUMENT",documentField:"verificationPlan",nextStage,...(executionBasis?{executionBasis}:{})}}});
    return committed.state;
  }
  async #tech(runtime,state,item){
    const root=await this.documentRootProvider(state.projectId),at=this.now();
    const previousTech=state.documentRefs.techManifest?await runtime.readDocumentReference(state.documentRefs.techManifest):null,currentTechRevision=previousTech?.receipt?.revision||0,nextTechRevision=currentTechRevision+1;
    const tech=await buildTech(root,nextTechRevision,at),acceptedTech=techManifestIndex(tech);
    let current=state,verificationHash;
    const verificationPassed=/#verification-plan$/u.test(item?.targetRef||"");
    if(state.settingsSnapshot.verificationPlanEnabled&&!verificationPassed)return state;
    if(state.settingsSnapshot.verificationPlanEnabled){
      const previousVerification=state.documentRefs.verificationPlan?await runtime.readDocumentReference(state.documentRefs.verificationPlan):null,currentVerificationRevision=previousVerification?.receipt?.revision||0,nextVerificationRevision=currentVerificationRevision+1;
      const value=validateProjectDocument("VERIFICATION_PLAN",await readJson(targetInside(root,"thinker/VERIFICATION_PLAN.json")),{acceptedTech});
      const committed=await runtime.writeVerificationPlan({kind:"VERIFICATION_PLAN",relativePath:"thinker/VERIFICATION_PLAN.json",value,authority:"model",expectedRevision:currentVerificationRevision,currentRevision:currentVerificationRevision,acceptedTech},{crossStore:{operationId:operation(state.runId,"verification",nextVerificationRevision),runId:state.runId,expectedStateRevision:current.stateRevision,command:{type:"ACTIVATE_DOCUMENT",documentField:"verificationPlan"}}});
      current=committed.state;verificationHash=committed.revision.bodyHash;
    }
    const task=await runtime.readDocumentReference(current.documentRefs.taskSnapshot),executionBasis=current.settingsSnapshot.usePlan?undefined:basis(current,task.receipt.bodyHash,at,{...(verificationHash?{verificationPlanHash:verificationHash}:{})});
    const committed=await runtime.writeTechManifest({kind:"TECH_MANIFEST",relativePath:"thinker/final/TECH_MANIFEST.json",value:tech,authority:"runtime",expectedRevision:currentTechRevision,currentRevision:currentTechRevision},{crossStore:{operationId:operation(state.runId,"tech",nextTechRevision),runId:state.runId,expectedStateRevision:current.stateRevision,command:{type:"ACTIVATE_DOCUMENT",documentField:"techManifest",...(executionBasis?{executionBasis}:{})}}});
    return committed.state;
  }
  async #plan(runtime,state){
    const root=await this.documentRootProvider(state.projectId),at=this.now(),techRevision=await runtime.readDocumentReference(state.documentRefs.techManifest),tech=JSON.parse(techRevision.artifact.serialized),acceptedTech=techManifestIndex(tech);
    const previousPlan=state.documentRefs.planManifest?await runtime.readDocumentReference(state.documentRefs.planManifest):null,currentPlanRevision=previousPlan?.receipt?.revision||0,nextPlanRevision=currentPlanRevision+1;
    const plan=validateProjectDocument("PLAN_MAP",await readJson(targetInside(root,"thinker/plan/PLAN.json"))),groups=[];
    for(const entry of plan.groups||[])groups.push({path:entry.file,body:await readJson(targetInside(root,`thinker/plan/${entry.file}`))});
    const profile=state.settingsSnapshot.projectPlanDetailProfile,promptProfile=profile==="high_guidance"?"high-guidance":profile,manifestGroups=[],orderedStepIds=[];
    for(const group of groups){const hash=hashProjectDocument("PLAN_GROUP",group.body,{acceptedTech}),groupId=stableId("group",`${group.path}\n${hash}`),stepIds=group.body.steps.map((step,index)=>stableId("step",`${groupId}\n${index}\n${JSON.stringify(step)}`));manifestGroups.push({groupId,path:group.path,hash,stepIds});orderedStepIds.push(...stepIds);}
    const manifest={schemaVersion:"PlanManifest.v1",manifestRevision:nextPlanRevision,techRevision:tech.revision,profile,promptProvenance:{buildPromptId:`project-plan.${promptProfile}.build.v2`,coveragePromptId:`project-plan.${promptProfile}.coverage-check.v2`,executionPromptId:`project-plan.${promptProfile}.execution-check.v2`,promptSetVersion:"v2"},groups:manifestGroups,orderedStepIds,createdAt:at};
    const task=await runtime.readDocumentReference(state.documentRefs.taskSnapshot),extra={techManifestHash:techRevision.receipt.bodyHash,planStepIds:orderedStepIds};
    if(state.documentRefs.verificationPlan)extra.verificationPlanHash=(await runtime.readDocumentReference(state.documentRefs.verificationPlan)).receipt.bodyHash;
    const executionBasis=basis(state,task.receipt.bodyHash,at,extra);
    const committed=await runtime.writePlanPackage({relativeRoot:"thinker/plan",package:{plan,groups,manifest},acceptedTech,expectedRevision:currentPlanRevision,currentRevision:currentPlanRevision},{crossStore:{operationId:operation(state.runId,"plan",nextPlanRevision),runId:state.runId,expectedStateRevision:state.stateRevision,command:{type:"ACTIVATE_DOCUMENT",documentField:"planManifest",executionBasis}}});
    return committed.state;
  }
}

module.exports={ProjectDocumentAcceptor,buildTech};
