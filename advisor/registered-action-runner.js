"use strict";

const {spawn}=require("child_process");

function terminateTree(child){
  if(!child.pid)return Promise.resolve();
  if(process.platform!=="win32"){try{process.kill(-child.pid,"SIGKILL");return Promise.resolve();}catch(error){if(error.code==="ESRCH")return Promise.resolve();return Promise.reject(error);}}
  return new Promise((resolve,reject)=>{
    const killer=spawn("taskkill",["/PID",String(child.pid),"/T","/F"],{windowsHide:true,shell:false,stdio:"ignore"});
    const timer=setTimeout(()=>reject(Object.assign(new Error("Owned process tree has not confirmed stopping."),{code:"ACTION_PROCESS_STOP_UNCONFIRMED"})),10000);
    const finish=error=>{clearTimeout(timer);error?reject(error):resolve();};
    killer.once("error",finish);killer.once("close",code=>finish(code===0?null:Object.assign(new Error("Process tree termination was not confirmed."),{code:"ACTION_PROCESS_STOP_UNCONFIRMED",exitCode:code})));
  });
}

function interpolate(value,parameters){
  return String(value).replace(/\$\{([A-Za-z][A-Za-z0-9_]*)\}/g,(_match,name)=>{
    if(!Object.prototype.hasOwnProperty.call(parameters,name))throw Object.assign(new Error(`Missing action parameter: ${name}`),{code:"MISSING_ACTION_PARAMETER"});
    const candidate=parameters[name];if(!["string","number","boolean"].includes(typeof candidate)||String(candidate).length>4096||/[\0\r\n]/.test(String(candidate)))throw Object.assign(new Error(`Invalid action parameter: ${name}`),{code:"INVALID_ACTION_PARAMETER"});
    return String(candidate);
  });
}

class RegisteredActionRunner{
  constructor({spawnProcess=spawn,clock=Date.now}={}){this.spawnProcess=spawnProcess;this.clock=clock;this.running=new Map();}
  list(){return [...this.running.entries()].map(([actionRunId,value])=>({actionRunId,commandId:value.commandId,actionId:value.action.id,projectId:value.projectId,pid:value.child.pid||null,startedAt:value.startedAt,stopRequested:value.stopRequested}));}
  run({actionRunId,commandId,projectId,action,parameters={}}){
    const args=action.args.map(value=>interpolate(value,parameters)),env={};
    for(const key of new Set(["PATH","Path","PATHEXT","SystemRoot","ComSpec",...(action.envAllowlist||[])]))if(process.env[key]!==undefined)env[key]=process.env[key];
    return new Promise((resolve,reject)=>{
      let settled=false,stdout=[],stderr=[],stdoutBytes=0,stderrBytes=0,timer;
      const child=this.spawnProcess(action.executable,args,{cwd:action.cwd,env,windowsHide:true,shell:false,detached:process.platform!=="win32",stdio:["ignore","pipe","pipe"]});
      let closeResolve;const closed=new Promise(resolve=>{closeResolve=resolve;});
      const record={child,commandId,projectId,action,startedAt:new Date(this.clock()).toISOString(),stopRequested:false,closed,stopping:null};this.running.set(actionRunId,record);
      record.stop=()=>{
        record.stopRequested=true;
        record.stopping ||= terminateTree(child);
        return record.stopping.then(()=>Promise.race([closed,new Promise((_,reject)=>{const stopTimer=setTimeout(()=>reject(Object.assign(new Error("Action streams have not closed."),{code:"ACTION_PROCESS_STOP_UNCONFIRMED"})),10000);closed.finally(()=>clearTimeout(stopTimer));})]));
      };
      const capture=(chunks,key,chunk)=>{const buffer=Buffer.from(chunk),used=key==="stdout"?stdoutBytes:stderrBytes,remaining=Math.max(0,action.logPolicy.maxBytes-used);if(remaining)chunks.push(buffer.subarray(0,remaining));if(key==="stdout")stdoutBytes+=buffer.length;else stderrBytes+=buffer.length;};
      child.stdout?.on("data",chunk=>capture(stdout,"stdout",chunk));child.stderr?.on("data",chunk=>capture(stderr,"stderr",chunk));
      const finish=(error,result)=>{if(settled)return;settled=true;clearTimeout(timer);this.running.delete(actionRunId);if(error)reject(error);else resolve({...result,stdout:Buffer.concat(stdout).toString("utf8"),stderr:Buffer.concat(stderr).toString("utf8"),stdoutTruncated:stdoutBytes>action.logPolicy.maxBytes,stderrTruncated:stderrBytes>action.logPolicy.maxBytes});};
      child.once("error",error=>{closeResolve();finish(Object.assign(error,{code:error.code||"ACTION_SPAWN_FAILED"}));});
      child.once("close",async(code,signal)=>{
        closeResolve();let stopError=null;try{await record.stopping;}catch(error){stopError=error;}
        finish(null,{status:stopError?"indeterminate":record.stopRequested?"stopped":code===0?"completed":"failed",exitCode:Number.isInteger(code)?code:null,signal:signal||null,pid:child.pid||null,startedAt:record.startedAt,finishedAt:new Date(this.clock()).toISOString()});
      });
      timer=setTimeout(()=>{record.stop().catch(()=>{});},action.timeoutMs);
    });
  }
  async stop(actionRunId){const record=this.running.get(String(actionRunId||""));if(!record)return {requested:false};await record.stop();return {requested:true,stopped:true,actionRunId:String(actionRunId)};}
}

module.exports={RegisteredActionRunner,interpolate};
