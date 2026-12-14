"use strict";

// Read-only projection of persisted transitions. No timers, guessed percentage,
// model counters or extra bookkeeping are required from agents.
function projectProgress(run,events=[]){
  const seen=new Set(),checks={},stages=[];
  for(const event of events){
    if(Number.isInteger(run.stateRevision)&&Number.isInteger(event.expectedStateRevision)&&event.expectedStateRevision>=run.stateRevision)continue;
    if(seen.has(event.eventId))continue;seen.add(event.eventId);
    const from=event.payload?.fromStage,to=event.payload?.toStage;
    if(from&&stages.at(-1)?.stage!==from)stages.push({stage:from,at:event.at});
    if(to&&to!==from)stages.push({stage:to,at:event.at});
    const item=run.workItems?.[event.workItemId],role=item?.role;
    if(!role||!['documentChecker','stepVerifier','finalSpec','finalFunctional','finalUiQuality','finalSafety','finalPerformance'].includes(role)||!['WORK_DONE','WORK_REVISE'].includes(event.type))continue;
    const row=checks[role]||(checks[role]={role,completed:0,withRemarks:0,lastOutcome:null});
    row.completed+=1;if(event.type==='WORK_REVISE')row.withRemarks+=1;row.lastOutcome=event.payload?.outcome||null;
  }
  if(stages.at(-1)?.stage!==run.stage)stages.push({stage:run.stage,at:run.updatedAt});
  const execution=Object.values(run.workItems||{}).filter(item=>item.kind==='EXECUTE');
  return {stages,checks:Object.values(checks),completedChecks:Object.values(checks).reduce((sum,row)=>sum+row.completed,0),completedExecutionJobs:execution.filter(item=>item.state==='DONE').length,activeExecutionJobs:execution.filter(item=>!['DONE','CANCELLED'].includes(item.state)).length,openIssues:Object.values(run.issues||{}).filter(item=>item.status!=='RESOLVED').length};
}
module.exports={projectProgress};
