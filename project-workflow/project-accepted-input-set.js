"use strict";

const fs=require("fs/promises");
const path=require("path");
const crypto=require("crypto");
const {writeAtomic}=require("../idea-architect/atomic-store");
const {headingTitles}=require("../idea-architect/markdown-sections");
const {validateProjectDocument,techManifestIndex,hashProjectDocument}=require("./strict-json-documents");

const VERSION="AcceptedInputSet.v1";
const HASH=/^sha256:[a-f0-9]{64}$/u;
const SAFE_ID=/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/u;

function inputError(message,code="PROJECT_ACCEPTED_INPUT_INVALID"){const error=new Error(message);error.code=code;return error;}
function digest(value){return `sha256:${crypto.createHash("sha256").update(value).digest("hex")}`;}
function normalized(value){const result=String(value||"").replace(/\\/gu,"/");if(!result||path.posix.isAbsolute(result)||result!==path.posix.normalize(result)||result.split("/").includes(".."))throw inputError(`Unsafe implementation package path: ${value}.`);return result;}
function inside(root,relative){const target=path.resolve(root,...normalized(relative).split("/")),back=path.relative(root,target);if(!back||back.startsWith("..")||path.isAbsolute(back))throw inputError(`Implementation package path escaped its root: ${relative}.`);return target;}
function headings(body){const values=headingTitles(body);if(!values.length)throw inputError("Every accepted TECH document must contain at least one Markdown heading.");if(new Set(values).size!==values.length)throw inputError("Accepted TECH headings must be unambiguous inside each document.");return values;}
function json(content,label){try{return JSON.parse(content);}catch(error){throw inputError(`${label} is not valid JSON: ${error.message}`);}}
function safePackageId(value){const result=String(value||"");if(!SAFE_ID.test(result))throw inputError("Implementation package id is invalid.");return result;}
function targetTechPath(packageId,relative){const source=relative.startsWith("technical/")?relative.slice("technical/".length):relative;return `accepted-input/${packageId}/tech/${normalized(source)}`;}
function technicalGround(packageId,value){return {document:targetTechPath(packageId,value.document),headings:[...(value.headings||[])]};}
function historicalIdeaDocument(relative){const value=normalized(relative);return value.startsWith("idea/")||path.posix.basename(value).toUpperCase()==="SOURCE_IDEA.MD";}

async function readVerifiedPackage(packageRoot,{expectedSource=null}={}){
  if(!path.isAbsolute(String(packageRoot||"")))throw inputError("Implementation package root must be absolute.");
  const root=path.resolve(packageRoot),manifestFile=path.join(root,"MANIFEST.json"),manifestContent=await fs.readFile(manifestFile).catch(error=>{throw inputError(`Implementation package manifest is unavailable: ${error.message}.`);}),manifest=json(manifestContent.toString("utf8"),"Implementation package manifest"),manifestHash=digest(manifestContent),packageId=safePackageId(manifest.package_id),documentsRoot=inside(root,String(manifest.documents_directory||"documents")),documents=[];
  if(manifest.publication_kind!=="idea-architect-verified-implementation-package"||!Array.isArray(manifest.documents)||!manifest.documents.length)throw inputError("Only a published verified Idea Architect package can be accepted.");
  if(expectedSource){
    const expected={packageId:"package_id",ideaWorkspaceId:"idea_workspace_id",technicalWorkspaceId:"technical_workspace_id",planWorkspaceId:"plan_workspace_id",canonicalDocument:"canonical_document",canonicalHash:"canonical_hash"};
    for(const [field,manifestField] of Object.entries(expected)){if(expectedSource[field]!==undefined&&expectedSource[field]!==null&&String(expectedSource[field])!==String(manifest[manifestField]??""))throw inputError(`Implementation package ${manifestField} does not belong to the selected Idea Architect source.`,"PROJECT_ACCEPTED_INPUT_SOURCE_MISMATCH");}
  }
  for(const entry of manifest.documents){
    const relativePath=normalized(entry?.relative_path),file=inside(documentsRoot,relativePath),content=await fs.readFile(file),contentHash=digest(content);
    if(!HASH.test(String(entry?.content_hash||""))||contentHash!==entry.content_hash)throw inputError(`Implementation document hash mismatch: ${relativePath}.`,`PROJECT_ACCEPTED_INPUT_CHANGED`);
    documents.push({relativePath,content,contentHash,entry:{...entry,relative_path:relativePath}});
  }
  const canonical=documents.find(item=>item.relativePath===manifest.canonical_document);
  if(!canonical||canonical.contentHash!==manifest.canonical_hash)throw inputError("Implementation package canonical document does not match its manifest.","PROJECT_ACCEPTED_INPUT_CHANGED");
  return {root,manifest,manifestHash,packageId,documents};
}

function compileAcceptedPackage(verified,{createdAt=new Date().toISOString()}={}){
  const {manifest,manifestHash,packageId,documents}=verified,sourceStage=String(manifest.source_stage||""),carriesTechnical=sourceStage==="TECHNICAL"||sourceStage.startsWith("PLAN_"),technical=carriesTechnical?documents.filter(item=>item.relativePath.endsWith(".md")&&(item.relativePath.startsWith("technical/")||!historicalIdeaDocument(item.relativePath))):[],techFiles=technical.map(item=>({relativePath:targetTechPath(packageId,item.relativePath),content:item.content.toString("utf8"),contentHash:item.contentHash,headings:headings(item.content.toString("utf8"))}));
  const hasTech=techFiles.length>0,techManifest=hasTech?validateProjectDocument("TECH_MANIFEST",{schemaVersion:"TechManifest.v1",revision:1,documents:techFiles.map(item=>({path:item.relativePath,headings:item.headings,hash:item.contentHash})),createdAt}):null,acceptedTech=techManifest?techManifestIndex(techManifest):null;
  const byPath=new Map(documents.map(item=>[item.relativePath,item]));let planPackage=null,verificationPlan=null,stepIds=[];
  const planDocument=byPath.get("plan/PLAN.json");
  if(planDocument){
    if(!acceptedTech)throw inputError("Accepted PLAN cannot be imported without accepted TECH.");
    const sourcePlan=json(planDocument.content.toString("utf8"),"PLAN.json"),plan=validateProjectDocument("PLAN_MAP",{schemaVersion:"PlanMap.v1",title:String(sourcePlan.title||"Implementation plan"),groups:(sourcePlan.groups||[]).map(group=>({file:`groups/${String(group.number).padStart(2,"0")}.json`,title:group.title,purpose:group.purpose}))}),groups=[],manifestGroups=[];
    for(const [index,mapEntry] of plan.groups.entries()){
      const source=byPath.get(`plan/${mapEntry.file}`);if(!source)throw inputError(`Accepted PLAN group is missing: ${mapEntry.file}.`);
      const body=json(source.content.toString("utf8"),mapEntry.file),group=validateProjectDocument("PLAN_GROUP",{schemaVersion:"PlanGroup.v1",title:body.title,purpose:body.purpose,protect:[...(sourcePlan.invariants||[])],steps:(body.steps||[]).map(step=>({title:step.title,implementation:step.implementation,technicalSections:(step.grounds||[]).map(value=>technicalGround(packageId,value)),protect:typeof step.protect==="string"&&step.protect.trim()?[step.protect.trim()]:[]}))},{acceptedTech});
      const indexed=(manifest.step_index||[]).filter(item=>Number(item.group)===index+1).sort((left,right)=>Number(left.step)-Number(right.step)),groupStepIds=group.steps.map((_,stepIndex)=>String(indexed[stepIndex]?.id||`import-${packageId}-g${index+1}-s${stepIndex+1}`));
      if(new Set(groupStepIds).size!==groupStepIds.length)throw inputError(`Accepted PLAN group contains duplicate step ids: ${mapEntry.file}.`);
      stepIds.push(...groupStepIds);groups.push({path:mapEntry.file,body:group});manifestGroups.push({groupId:`import-${packageId}-g${index+1}`,path:mapEntry.file,hash:hashProjectDocument("PLAN_GROUP",group,{acceptedTech}),stepIds:groupStepIds});
    }
    const profile=manifest.plan_profile==="detailed"?"high_guidance":"standard",planManifest=validateProjectDocument("PLAN_MANIFEST",{schemaVersion:"PlanManifest.v1",manifestRevision:1,techRevision:1,profile,promptProvenance:{buildPromptId:"idea-architect.accepted-plan",coveragePromptId:"idea-architect.accepted-plan",executionPromptId:"idea-architect.accepted-plan",promptSetVersion:String(manifest.document_policy||"published-v1")},groups:manifestGroups,orderedStepIds:stepIds,createdAt});
    planPackage={plan,groups,manifest:planManifest};
    const sourceVerification=byPath.get("plan/VERIFICATION_PLAN.json");
    if(sourceVerification){const value=json(sourceVerification.content.toString("utf8"),"VERIFICATION_PLAN.json");verificationPlan=validateProjectDocument("VERIFICATION_PLAN",{schemaVersion:"VerificationPlan.v1",checks:(value.checks||[]).map(check=>({title:check.title,procedure:check.procedure,expectedResult:check.expected_result,technicalSections:(check.technical_references||[]).map(item=>technicalGround(packageId,item)),requiresApplication:Boolean(check.requires_running_application),requiresVisualEvidence:Boolean(check.requires_visual_evidence),userAcceptanceRequired:Boolean(check.user_acceptance_required)}))},{acceptedTech});}
  }
  return {schemaVersion:VERSION,packageId,source:{ideaWorkspaceId:String(manifest.idea_workspace_id||""),...(manifest.technical_workspace_id?{technicalWorkspaceId:String(manifest.technical_workspace_id)}:{}),...(manifest.plan_workspace_id?{planWorkspaceId:String(manifest.plan_workspace_id)}:{}),sourceStage:String(manifest.source_stage||""),sourceRevision:Number(manifest.source_revision||0),canonicalDocument:manifest.canonical_document,canonicalHash:manifest.canonical_hash,manifestHash},hasTech,hasPlan:Boolean(planPackage),hasVerificationPlan:Boolean(verificationPlan),techFiles,techManifest,planPackage,verificationPlan,orderedStepIds:stepIds};
}

async function importAcceptedInputSet({runtime,documentRoot,packageRoot,implementationSessionId=null,expectedSource=null,createdAt=new Date().toISOString()}={}){
  if(!runtime||typeof runtime.writeTechManifest!=="function"||typeof runtime.writePlanPackage!=="function"||typeof runtime.writeVerificationPlan!=="function")throw inputError("Project runtime document writers are required.");
  const compiled=compileAcceptedPackage(await readVerifiedPackage(packageRoot,{expectedSource}),{createdAt});
  if(!compiled.hasTech)return {...compiled,...(implementationSessionId?{implementationSessionId}:{}),documentRefs:{},receiptHashes:{}};
  for(const item of compiled.techFiles)await writeAtomic(inside(path.resolve(documentRoot),item.relativePath),item.content);
  const tech=await runtime.writeTechManifest({relativePath:`accepted-input/${compiled.packageId}/TECH_MANIFEST.json`,value:compiled.techManifest,expectedRevision:0,currentRevision:0});
  let plan=null,verification=null;
  if(compiled.planPackage)plan=await runtime.writePlanPackage({relativeRoot:`accepted-input/${compiled.packageId}/plan`,package:compiled.planPackage,acceptedTech:compiled.techManifest,expectedRevision:0,currentRevision:0});
  if(compiled.verificationPlan)verification=await runtime.writeVerificationPlan({relativePath:`accepted-input/${compiled.packageId}/VERIFICATION_PLAN.json`,value:compiled.verificationPlan,expectedRevision:0,currentRevision:0,acceptedTech:techManifestIndex(compiled.techManifest)});
  return {schemaVersion:VERSION,packageId:compiled.packageId,...(implementationSessionId?{implementationSessionId}:{}),source:compiled.source,hasTech:true,hasPlan:Boolean(plan),hasVerificationPlan:Boolean(verification),orderedStepIds:[...compiled.orderedStepIds],documentRefs:{techManifest:tech.revisionRef, ...(plan?{planManifest:plan.revisionRef}:{}), ...(verification?{verificationPlan:verification.revisionRef}:{})},receiptHashes:{techManifestHash:tech.bodyHash,...(plan?{planManifestHash:plan.bodyHash}:{}),...(verification?{verificationPlanHash:verification.bodyHash}:{})}};
}

function validateAcceptedInputSet(value){
  if(!value||typeof value!=="object"||Array.isArray(value))throw inputError("AcceptedInputSet is required.");
  const allowed=new Set(["schemaVersion","packageId","implementationSessionId","source","hasTech","hasPlan","hasVerificationPlan","orderedStepIds","documentRefs","receiptHashes","taskInputSnapshot"]);for(const key of Object.keys(value))if(!allowed.has(key))throw inputError(`AcceptedInputSet contains unknown field ${key}.`);
  if(value.schemaVersion!==VERSION)throw inputError("AcceptedInputSet schema version is unsupported.");safePackageId(value.packageId);if(value.implementationSessionId!==undefined&&!SAFE_ID.test(String(value.implementationSessionId||"")))throw inputError("AcceptedInputSet implementation session id is invalid.");
  if(!value.source||typeof value.source!=="object"||Array.isArray(value.source)||!HASH.test(String(value.source.canonicalHash||""))||!HASH.test(String(value.source.manifestHash||""))||!Number.isSafeInteger(value.source.sourceRevision)||value.source.sourceRevision<1)throw inputError("AcceptedInputSet source provenance is invalid.");
  for(const key of ["hasTech","hasPlan","hasVerificationPlan"])if(typeof value[key]!=="boolean")throw inputError(`AcceptedInputSet ${key} must be boolean.`);
  if(!Array.isArray(value.orderedStepIds)||new Set(value.orderedStepIds).size!==value.orderedStepIds.length||value.orderedStepIds.some(item=>!SAFE_ID.test(String(item))))throw inputError("AcceptedInputSet ordered step ids are invalid.");
  const refs=value.documentRefs||{},hashes=value.receiptHashes||{};for(const [key,enabled] of [["techManifest",value.hasTech],["planManifest",value.hasPlan],["verificationPlan",value.hasVerificationPlan]]){if(Boolean(refs[key])!==enabled||Boolean(hashes[`${key}Hash`])!==enabled)throw inputError(`AcceptedInputSet ${key} reference/hash presence is inconsistent.`);if(enabled&&(!String(refs[key]).includes("revision=")||!HASH.test(String(hashes[`${key}Hash`]||""))))throw inputError(`AcceptedInputSet ${key} binding is invalid.`);}
  if(value.taskInputSnapshot!==undefined){
    const snapshot=value.taskInputSnapshot,keys=new Set(["schemaVersion","snapshotHash","generation","setRevision","taskRevised","documents"]);
    if(!snapshot||typeof snapshot!=="object"||Array.isArray(snapshot)||Object.keys(snapshot).some(key=>!keys.has(key))||snapshot.schemaVersion!=="ProjectTaskInputSnapshot.v1"||!HASH.test(String(snapshot.snapshotHash||""))||!Number.isSafeInteger(snapshot.generation)||snapshot.generation<1||!Number.isSafeInteger(snapshot.setRevision)||snapshot.setRevision<1||typeof snapshot.taskRevised!=="boolean"||!Array.isArray(snapshot.documents)||!snapshot.documents.length)throw inputError("AcceptedInputSet task input snapshot is invalid.");
    const seen=new Set();for(const item of snapshot.documents){const itemKeys=new Set(["attachmentId","relativePath","role","format","revision","contentHash","snapshotPath"]);if(!item||typeof item!=="object"||Array.isArray(item)||Object.keys(item).some(key=>!itemKeys.has(key))||!SAFE_ID.test(String(item.attachmentId||""))||typeof item.relativePath!=="string"||!item.relativePath||path.posix.isAbsolute(item.relativePath)||path.posix.normalize(item.relativePath.replace(/\\/gu,"/"))!==item.relativePath.replace(/\\/gu,"/")||!['idea','tech','plan','verification','supplemental'].includes(item.role)||typeof item.format!=="string"||!Number.isSafeInteger(item.revision)||item.revision<1||!HASH.test(String(item.contentHash||""))||typeof item.snapshotPath!=="string"||!path.isAbsolute(item.snapshotPath))throw inputError("AcceptedInputSet task input snapshot document is invalid.");if(seen.has(item.attachmentId))throw inputError("AcceptedInputSet task input snapshot contains duplicate documents.");seen.add(item.attachmentId);}
  }
  if(value.hasPlan&&(!value.hasTech||!value.orderedStepIds.length))throw inputError("Accepted PLAN requires TECH and ordered steps.");if(value.hasVerificationPlan&&!value.hasTech)throw inputError("Accepted VERIFICATION_PLAN requires TECH.");
  return JSON.parse(JSON.stringify(value));
}

module.exports={VERSION,readVerifiedPackage,compileAcceptedPackage,importAcceptedInputSet,validateAcceptedInputSet};
