"use strict";

const fs=require("fs/promises");
const path=require("path");
const crypto=require("crypto");
const {validatePlan,validateGroup,validateVerification}=require("../idea-architect/plan-service");
const {writeAtomic}=require("./workflow-store");

const digest=value=>`sha256:${crypto.createHash("sha256").update(value).digest("hex")}`;
const headings=markdown=>String(markdown||"").split(/\r?\n/u).map(line=>/^#{1,6}\s+(.+?)\s*$/u.exec(line)?.[1]?.trim()).filter(Boolean);

function documentByRelative(handoff,relativePath){return (handoff?.documents||[]).find(item=>item.relativePath===relativePath)||null;}

async function inspectAttachedJsonPlan(handoff,{requireVerificationPlan=false}={}){
  if(!handoff?.preplanned||handoff.canonicalDocument!=="plan/PLAN.json")throw Object.assign(new Error("В прикреплённом пакете нет готового JSON-плана."),{code:"ATTACHED_PLAN_MISSING"});
  if(!handoff.packageId||!handoff.canonicalHash)throw Object.assign(new Error("Дескриптор прикреплённого JSON-плана не содержит packageId или canonicalHash."),{code:"ATTACHED_PLAN_INVALID"});
  const manifest={documents:[]},contents=new Map(),packageRoot=handoff.packageRoot?path.resolve(handoff.packageRoot):null;
  for(const document of handoff.documents||[]){
    const relative=String(document.relativePath||"").replace(/\\/gu,"/");
    if(!relative||path.posix.isAbsolute(relative)||relative.split("/").some(part=>!part||part==="."||part==="..")||contents.has(relative))throw Object.assign(new Error(`Недопустимый или повторяющийся путь в прикреплённом пакете: ${relative||"<empty>"}.`),{code:"ATTACHED_PLAN_INVALID"});
    const sourcePath=path.resolve(String(document.sourcePath||""));
    if(packageRoot){const fromPackage=path.relative(packageRoot,sourcePath);if(fromPackage.startsWith("..")||path.isAbsolute(fromPackage))throw Object.assign(new Error(`Документ прикреплённого пакета находится вне packageRoot: ${relative}.`),{code:"ATTACHED_PLAN_INVALID"});}
    const content=await fs.readFile(sourcePath);
    const actual=digest(content),expected=String(document.contentHash||"");
    if(expected&&actual!==expected)throw Object.assign(new Error(`Прикреплённый пакет изменился: ${document.relativePath}.`),{code:"ATTACHED_PLAN_CHANGED"});
    const text=content.toString("utf8");contents.set(relative,text);
    manifest.documents.push({relative_path:relative,content_hash:actual,size:content.length,headings:/\.md$/iu.test(relative)?headings(text):[]});
  }
  const planText=contents.get("plan/PLAN.json");if(!planText)throw Object.assign(new Error("В прикреплённом пакете отсутствует plan/PLAN.json."),{code:"ATTACHED_PLAN_MISSING"});
  if(handoff.canonicalHash&&digest(planText)!==handoff.canonicalHash)throw Object.assign(new Error("Канонический хеш прикреплённого PLAN.json не совпадает с дескриптором передачи."),{code:"ATTACHED_PLAN_CHANGED"});
  let plan;try{plan=JSON.parse(planText);}catch(error){throw Object.assign(new Error(`plan/PLAN.json содержит некорректный JSON: ${error.message}`),{code:"ATTACHED_PLAN_INVALID"});}
  const profile=["standard","detailed"].includes(handoff.planProfile)?handoff.planProfile:plan.profile;
  const groups=validatePlan(plan,profile,manifest),groupDocuments=[];
  for(const group of groups){const relative=`plan/${group.relative_path}`,text=contents.get(relative);if(!text)throw Object.assign(new Error(`В прикреплённом пакете отсутствует ${relative}.`),{code:"ATTACHED_PLAN_INVALID"});let value;try{value=JSON.parse(text);}catch(error){throw Object.assign(new Error(`${relative} содержит некорректный JSON: ${error.message}`),{code:"ATTACHED_PLAN_INVALID"});}validateGroup(value,manifest,group);groupDocuments.push({relativePath:relative,value,text});}
  const verificationText=contents.get("plan/VERIFICATION_PLAN.json")||null;
  let verification=null;if(verificationText){try{verification=JSON.parse(verificationText);}catch(error){throw Object.assign(new Error(`plan/VERIFICATION_PLAN.json содержит некорректный JSON: ${error.message}`),{code:"ATTACHED_PLAN_INVALID"});}validateVerification(verification,manifest);}else if(requireVerificationPlan)throw Object.assign(new Error("В прикреплённом пакете отсутствует VERIFICATION_PLAN.json, выбранный в настройках."),{code:"ATTACHED_VERIFICATION_PLAN_MISSING"});
  const artifactSetHash=digest(JSON.stringify([...contents.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([relative,text])=>[relative,digest(text)])));
  const planArtifactRecords=[["PLAN.json",digest(planText)],...groupDocuments.map(group=>[group.relativePath.replace(/^plan\//u,""),digest(group.text)]),...(verificationText?[["VERIFICATION_PLAN.json",digest(verificationText)]]:[])];
  const planArtifactSetHash=digest(JSON.stringify(planArtifactRecords));
  return {plan,planText,profile,groups,groupDocuments,verification,verificationText,artifactSetHash,planArtifactSetHash};
}

async function materializeAttachedJsonPlan(handoff,paths,options={}){
  const inspected=await inspectAttachedJsonPlan(handoff,options);await fs.mkdir(paths.planGroups,{recursive:true});
  // The run-local snapshot preserves the accepted bytes. Re-serializing valid JSON
  // would change its canonical hash before the first worker turn.
  await writeAtomic(paths.plan,inspected.planText);
  for(const group of inspected.groupDocuments){const number=Number(group.value.group_number),target=path.join(paths.planGroups,`${String(number).padStart(2,"0")}.json`);await writeAtomic(target,group.text);}
  if(inspected.verification)await writeAtomic(paths.verificationPlan,inspected.verificationText);
  return {schemaVersion:"PlanBinding.v1",source:"attached",packageId:handoff.packageId,implementationSessionId:handoff.implementationSessionId||null,profile:inspected.profile,canonicalHash:handoff.canonicalHash,artifactSetHash:inspected.artifactSetHash,planArtifactSetHash:inspected.planArtifactSetHash,planPath:paths.plan,verificationPlanPath:inspected.verification?paths.verificationPlan:null,createdAt:new Date().toISOString()};
}

module.exports={inspectAttachedJsonPlan,materializeAttachedJsonPlan};
