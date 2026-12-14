"use strict";

const fs=require("node:fs/promises");
const path=require("node:path");
const {runProcess,canceled}=require("./runner-process");

const PREFIX="VSC_AUTOTEST_EVENT ";
function safeEnv(source=process.env){const result={};for(const [key,value] of Object.entries(source)){if(/TOKEN|SECRET|PASSWORD|CREDENTIAL|API_KEY/iu.test(key))continue;result[key]=String(value);}return result;}

class NodeTestAdapter{
  constructor({workerPath=path.join(__dirname,"node-runner-worker.js"),nodePath=process.execPath}={}){this.workerPath=workerPath;this.nodePath=nodePath;}
  async runFile({file,cwd,runRoot,signal,onEvent=()=>{},onProcessState,onStopScope,onStopProof,assertSpawn,timeoutMs=60000}){
    if(signal?.aborted)throw canceled();
    const runnerEnv=safeEnv();if(process.versions?.electron)runnerEnv.ELECTRON_RUN_AS_NODE="1";
    await fs.mkdir(runRoot,{recursive:true});const requestPath=path.join(runRoot,`request-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);await fs.writeFile(requestPath,JSON.stringify({files:[path.resolve(file)],cwd:path.resolve(cwd),env:runnerEnv},null,2));
    const events=[];let buffer="",eventsTruncated=false;
    const emit=event=>{if(events.length<10000)events.push(event);else eventsTruncated=true;onEvent(event);};
    const line=value=>{if(value.startsWith(PREFIX)){try{emit(JSON.parse(value.slice(PREFIX.length)));}catch(_){emit({type:"worker:invalid-event",data:{message:"Некорректное событие runner"}});}}else if(value)emit({type:"test:stdout",data:{message:value.slice(-16000)}});};
    try{
      const result=await runProcess({executable:this.nodePath,args:[this.workerPath,requestPath],cwd,env:runnerEnv,signal,timeoutMs,onProcessState,onStopScope,onStopProof,assertSpawn,
        onStdout:chunk=>{buffer+=chunk;let end;while((end=buffer.indexOf("\n"))>=0){line(buffer.slice(0,end).replace(/\r$/u,""));buffer=buffer.slice(end+1);}if(buffer.length>1024*1024){line(buffer);buffer="";eventsTruncated=true;}},
        onStderr:chunk=>emit({type:"test:stderr",data:{message:chunk.slice(-16000)}})});
      if(buffer)line(buffer);return {...result,events,eventsTruncated};
    }finally{await fs.rm(requestPath,{force:true}).catch(()=>{});}
  }
}

module.exports={NodeTestAdapter,safeEnv};
