"use strict";

const {safeEnv}=require("./node-test-adapter");
const {runProcess}=require("./runner-process");

class ScenarioAdapter{
  constructor({nodePath=process.execPath}={}){this.nodePath=nodePath;}
  async runFile({file,cwd,signal,onEvent=()=>{},onProcessState,onStopScope,onStopProof,assertSpawn,timeoutMs=600000}){
    const env=safeEnv();if(process.versions?.electron)env.ELECTRON_RUN_AS_NODE="1";
    const result=await runProcess({executable:this.nodePath,args:[file],cwd,env,signal,timeoutMs,onProcessState,onStopScope,onStopProof,assertSpawn,
      onStdout:chunk=>onEvent({type:"scenario:stdout",data:{message:chunk.slice(-16000)}}),
      onStderr:chunk=>onEvent({type:"scenario:stderr",data:{message:chunk.slice(-16000)}})});
    return {...result,events:[]};
  }
}

module.exports={ScenarioAdapter};
