"use strict";

const fs=require("fs/promises");
const os=require("os");
const path=require("path");
const {performance}=require("perf_hooks");
const {RecoveryService,AiSafetyService}=require("../productivity-service");
const {CodeMapService}=require("../code-map-service");

const average=values=>values.reduce((sum,value)=>sum+value,0)/Math.max(1,values.length);
const round=value=>Math.round(value*10)/10;
const stamp=()=>new Date().toISOString().replace(/[:.]/g,"-");

async function timed(action){const started=performance.now(),value=await action();return {value,ms:performance.now()-started};}

async function createFixture(root){
  const writes=[];
  for(let directoryIndex=0;directoryIndex<30;directoryIndex++){
    const directory=path.join(root,`feature-${directoryIndex}`);await fs.mkdir(directory,{recursive:true});
    for(let fileIndex=0;fileIndex<40;fileIndex++)writes.push(fs.writeFile(path.join(directory,`module-${fileIndex}.js`),`export function feature${directoryIndex}_${fileIndex}(value){ return value + ${fileIndex}; }\n`,"utf8"));
  }
  for(let offset=0;offset<writes.length;offset+=100)await Promise.all(writes.slice(offset,offset+100));
}

async function main(){
  const applicationRoot=path.resolve(__dirname,".."),temporaryRoot=await fs.mkdtemp(path.join(os.tmpdir(),"vsc-productivity-perf-")),projectRoot=path.join(temporaryRoot,"project"),userDataPath=path.join(temporaryRoot,"user-data"),artifactRoot=path.join(applicationRoot,"artifacts","productivity-performance",stamp());
  await fs.mkdir(projectRoot,{recursive:true});await fs.mkdir(artifactRoot,{recursive:true});
  let maximumEventLoopDelay=0,lastHeartbeat=performance.now();
  const heartbeat=setInterval(()=>{const current=performance.now();maximumEventLoopDelay=Math.max(maximumEventLoopDelay,current-lastHeartbeat-10);lastHeartbeat=current;},10);
  try{
    await createFixture(projectRoot);
    const codeMapService=new CodeMapService(),treeRun=await timed(()=>codeMapService.projectTree(projectRoot));
    const recoveryService=new RecoveryService({userDataPath,maxHistory:40}),snapshotTimes=[];
    for(let index=0;index<25;index++){
      const payload={version:1,index,nodes:Array.from({length:4000},(_,nodeIndex)=>({id:`${index}-${nodeIndex}`,title:`Node ${nodeIndex}`,description:"x".repeat(80),x:nodeIndex%40,y:Math.floor(nodeIndex/40)})),connections:[]};
      const result=await timed(()=>recoveryService.saveSnapshot(projectRoot,payload,{reason:"performance-smoke"}));snapshotTimes.push(result.ms);
    }
    const recoveryPaths=recoveryService.paths(projectRoot),historyStat=await fs.stat(recoveryPaths.history),recoveryInfo=await recoveryService.inspect(projectRoot,"");
    const aiSafetyService=new AiSafetyService({userDataPath,codeMapService}),firstPreflight=await timed(()=>aiSafetyService.preflight(projectRoot,{scope:{kind:"project",path:""},mode:"code",modelId:"performance",reasoningEffort:"low"})),secondPreflight=await timed(()=>aiSafetyService.preflight(projectRoot,{scope:{kind:"project",path:""},mode:"code",modelId:"performance",reasoningEffort:"low"}));
    await new Promise(resolve=>setTimeout(resolve,30));
    const report={ok:true,fixture:{files:1200,directories:30},projectTree:{milliseconds:round(treeRun.ms),entries:treeRun.value.entries.length},recovery:{snapshots:recoveryInfo.history.length,averageMilliseconds:round(average(snapshotTimes)),maximumMilliseconds:round(Math.max(...snapshotTimes)),historyIndexBytes:historyStat.size},aiPreflight:{firstMilliseconds:round(firstPreflight.ms),cachedMilliseconds:round(secondPreflight.ms),included:firstPreflight.value.included.length,secretCacheEntries:aiSafetyService.secretScanCache.size},maximumEventLoopDelayMilliseconds:round(maximumEventLoopDelay)};
    if(treeRun.value.entries.length!==1230)throw new Error(`Project tree lost entries: ${treeRun.value.entries.length}`);
    if(recoveryInfo.history.length!==25||historyStat.size>64*1024)throw new Error(`Recovery history is inefficient: ${JSON.stringify(report.recovery)}`);
    if(average(snapshotTimes)>100||Math.max(...snapshotTimes)>300)throw new Error(`Recovery writes exceed the performance budget: ${JSON.stringify(report.recovery)}`);
    if(firstPreflight.value.included.length!==1200||secondPreflight.value.included.length!==1200)throw new Error("AI preflight lost project files.");
    if(treeRun.ms>5000||firstPreflight.ms>5000||secondPreflight.ms>5000)throw new Error("A background project operation exceeded five seconds.");
    await fs.writeFile(path.join(artifactRoot,"report.json"),JSON.stringify(report,null,2),"utf8");process.stdout.write(`${JSON.stringify({...report,artifactRoot},null,2)}\n`);
  }finally{clearInterval(heartbeat);await fs.rm(temporaryRoot,{recursive:true,force:true});}
}

main().catch(error=>{process.stderr.write(`${error.stack||error.message}\n`);process.exitCode=1;});
