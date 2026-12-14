"use strict";

const fs=require("fs/promises");
const path=require("path");
const crypto=require("crypto");

function evidenceError(message){const error=new Error(message);error.code="PROJECT_EXECUTION_EVIDENCE_INVALID";return error;}
function hash(bytes){return `sha256:${crypto.createHash("sha256").update(bytes).digest("hex")}`;}
function within(root,relative){const normalized=String(relative||"").replace(/\\/gu,"/"),target=path.resolve(root,...normalized.split("/")),back=path.relative(root,target);if(!normalized||normalized.startsWith("../")||path.isAbsolute(normalized)||back.startsWith("..")||path.isAbsolute(back))throw evidenceError(`Protected path escaped the project root: ${relative}.`);return target;}

async function buildProjectExecutionEvidence({run,taskValue,projectRoot,receipts,readFile=fs.readFile}={}){
  if(!run||!taskValue||typeof projectRoot!=="string"||!path.isAbsolute(projectRoot)||!Array.isArray(receipts))throw evidenceError("Run, taskValue, absolute projectRoot and receipts are required.");
  const protectedFiles=[];
  for(const relativePath of taskValue.protect||[]){
    const absolute=within(projectRoot,relativePath),initialDocument=receipts.flatMap(receipt=>receipt.payload?.contextDelivery?.documents||[]).find(document=>path.resolve(String(document.sourcePath||"")).toLowerCase()===absolute.toLowerCase()),currentHash=await readFile(absolute).then(hash).catch(()=>null);
    protectedFiles.push({relativePath:String(relativePath),initialHash:initialDocument?.contentHash||null,currentHash,unchanged:Boolean(initialDocument?.contentHash&&currentHash===initialDocument.contentHash)});
  }
  const timeline=Object.values(run.workItems||{}).filter(work=>work.kind==="EXECUTE"||work.role==="stepVerifier").sort((left,right)=>String(left.createdAt||"").localeCompare(String(right.createdAt||""))||String(left.workItemId||"").localeCompare(String(right.workItemId||""))).map(work=>{
    const receipt=receipts.filter(item=>item.payload?.workItemId===work.workItemId).at(-1)?.payload;
    return {workItemId:work.workItemId,kind:work.kind,role:work.role,targetRef:work.targetRef,state:work.state,attemptNo:work.attemptNo,dependsOn:[...(work.dependsOn||[])],completedAt:work.updatedAt,result:receipt?.structuredOutput||null,fileState:receipt?.fileState||null,changedPaths:[...(receipt?.mutationEvidence?.changedPaths||[])],activities:(receipt?.activities||[]).filter(activity=>activity.status==="completed").map(activity=>({activityType:activity.activityType,paths:[...(activity.paths||[])],commandKind:activity.commandKind||null,outcome:activity.outcome||null}))};
  });
  return {schemaVersion:"ProjectExecutionEvidence.v1",baselineRef:run.baselineRef,candidateRef:run.candidateRef,protectedFiles,timeline};
}

module.exports={buildProjectExecutionEvidence};
