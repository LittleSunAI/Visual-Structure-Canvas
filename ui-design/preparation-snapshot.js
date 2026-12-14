"use strict";
const {acceptedPage}=require("./job-scope");
function preparationSnapshot(state){
 if(!state.plan)return null;
 const seen=new Set(),jobs=[...state.jobs].reverse().filter(job=>{if(!job.scope||!job.documents)return false;const key=JSON.stringify([job.scope.screenId,[...job.scope.partIds].sort(),job.role]);if(seen.has(key))return false;seen.add(key);return true;}).reverse();
 return {plan:state.plan,acceptedPages:state.demonstrations.filter(d=>d.acceptedPage).map(d=>({id:d.id,acceptedPage:d.acceptedPage})),jobs:jobs.map(j=>({id:j.id,role:j.role,scope:j.scope,documents:j.documents,result:j.result,modelId:j.modelId,reasoningEffort:j.reasoningEffort}))};
}
function assertPreparedPlan(state){
 if(!state.plan)return;
 if(!state.plan.acceptedBy||state.plan.units.some(unit=>!acceptedPage(state,unit.screenId)))throw Object.assign(new Error("План ещё не имеет принятой актуальной подготовки всех порученных страниц."),{code:"UI_DESIGN_PREPARATION_INCOMPLETE"});
}
module.exports={preparationSnapshot,assertPreparedPlan};
