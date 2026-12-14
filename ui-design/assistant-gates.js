"use strict";
const crypto=require("node:crypto");
const version=job=>crypto.createHash("sha256").update(JSON.stringify([job.id,job.turnId,job.result,job.scope])).digest("hex");
const holds=state=>(state.assistantGates||[]).some(g=>g.status==="reached"&&g.waitForUser===true);
function result(state,role){const job=[...state.jobs].reverse().find(j=>j.role===role&&j.status==="complete"&&j.result?.outcome==="complete"&&j.resultCurrent!==false&&!j.cancelRequested);return job?{jobId:job.id,turnId:job.turnId||null,version:version(job),summary:job.result.summary||"",resultRefs:job.result.resultRefs||[]}:null;}
function reach(state,job){if(job.status!=="complete"||job.result?.outcome!=="complete"||job.resultCurrent===false||job.cancelRequested)return;for(const gate of state.assistantGates||[])if(gate.status==="armed"&&gate.role===job.role&&gate.lastVersion!==version(job)){gate.status="reached";gate.lastVersion=version(job);gate.jobId=job.id;gate.turnId=job.turnId||null;}}
function assertUnheld(state){if(holds(state))throw Object.assign(Error("Ассистент ожидает проверки человеком; продолжите эту просьбу перед дальнейшей работой."),{code:"UI_ASSISTANT_WAIT"});}
module.exports={version,holds,result,reach,assertUnheld};
