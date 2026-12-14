"use strict";
const {setTimeout:delay}=require("node:timers/promises");
const stopped=()=>Object.assign(new Error("Действие логирования остановлено."),{code:"LOGGING_STOPPED"});

// Uses the existing coordinator. Model turns keep their admission slot, but
// source writes are claimed only for the file action and its local commands.
async function withLoggingResources({resources,admission,context,signal,validate=()=>{},onLeaseLost=()=>{}},action){
  let lease;
  while(!lease){
    if(signal?.aborted)throw stopped();validate();
    const result=await resources.acquire({projectId:context.projectId,ownerType:"project-logging",ownerId:context.ownerId,claims:[
      {namespace:"project-baseline",domain:"source",mode:"write",confidence:"exact"},
      {namespace:"project-baseline",domain:"logging",mode:"write",confidence:"exact"}
    ]});
    if(result.granted)lease=result.lease;
    else try{await delay(250,undefined,{signal});}catch(cause){if(signal?.aborted)throw stopped();throw cause;}
  }
  let lost=null;
  const heartbeat=setInterval(()=>resources.heartbeat(lease.leaseId,lease.generation).catch(cause=>{lost=cause;onLeaseLost(cause);}),10000);heartbeat.unref?.();
  try{
    if(signal?.aborted)throw stopped();validate();
    const result=await action();if(lost)throw lost;return result;
  }finally{
    clearInterval(heartbeat);
    await resources.release(lease.leaseId,lease.generation);
    await admission.refreshResourceWaiters();
  }
}
module.exports={withLoggingResources};
