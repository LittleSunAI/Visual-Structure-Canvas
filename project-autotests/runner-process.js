"use strict";
const {spawn}=require("node:child_process");
const OUTPUT_LIMIT=1024*1024;
const canceled=()=>Object.assign(new Error("Запуск остановлен до исполнения."),{code:"AUTOTEST_CANCELED"});
// Terminate the owned tree before its parent disappears. Never block Electron.
async function killTree(child,{onStopScope=async()=>{},onStopProof=async()=>{}}={}){
  if(!child.pid)return Promise.resolve();
  if(process.platform!=="win32"){
    try{process.kill(-child.pid,"SIGKILL");}catch(_){try{child.kill("SIGKILL");}catch(_){}}
    return Promise.resolve();
  }
  const tree=require('../codex/windows-terminal-tree');
  try{const captured=await tree.captureWindowsTerminalTree(child.pid);if(!captured.some(row=>row.pid===child.pid))throw Error('Original process disappeared before its descendants were captured.');let saveError;try{await onStopScope({rootPid:child.pid,processes:captured});}catch(cause){saveError=cause;}await tree.stopWindowsTerminalProcesses(captured);if(saveError)throw saveError;await onStopProof();}
  catch(cause){throw Object.assign(Error('Не подтверждена остановка собственного дерева Автотестов: '+cause.message),{code:'NATIVE_STOP_UNCONFIRMED',nativeEffectUnknown:true});}
}
function runProcess({executable,args,cwd,env,signal,timeoutMs,onStdout=()=>{},onStderr=()=>{},onProcessState=()=>{},onStopScope,onStopProof,assertSpawn=()=>{}}){
  if(signal?.aborted)return Promise.reject(canceled());
  return new Promise((resolve,reject)=>{
    assertSpawn();
    const child=spawn(executable,args,{cwd,env,stdio:["ignore","pipe","pipe"],windowsHide:true,shell:false,detached:process.platform!=="win32"});
    let stdout="",stderr="",outputTruncated=false,stopping=null,failure=null,closed=false;
    const observe=status=>{try{onProcessState({pid:child.pid??null,status,observedAt:new Date().toISOString()});}catch(_){/* Observation cannot alter native execution. */}};
    child.once('spawn',()=>observe(signal?.aborted?'pausing':'running'));
    const append=(previous,chunk)=>{const value=previous+chunk;if(value.length>OUTPUT_LIMIT)outputTruncated=true;return value.slice(-OUTPUT_LIMIT);};
    const requestStop=()=>{stopping ||= killTree(child,{onStopScope,onStopProof});stopping.catch(()=>{});observe('pausing');};
    const abort=()=>{failure ||= canceled();requestStop();};
    signal?.addEventListener("abort",abort,{once:true});if(signal?.aborted)abort();
    child.stdout.setEncoding("utf8");child.stderr.setEncoding("utf8");
    child.stdout.on("data",chunk=>{stdout=append(stdout,chunk);onStdout(chunk);});
    child.stderr.on("data",chunk=>{stderr=append(stderr,chunk);onStderr(chunk);});
    const timer=setTimeout(()=>{failure=Object.assign(new Error(`Запуск превысил лимит ${timeoutMs} мс.`),{code:"AUTOTEST_TIMEOUT"});requestStop();},timeoutMs);timer.unref?.();
    const finish=async(code,cause)=>{if(closed)return;closed=true;clearTimeout(timer);signal?.removeEventListener("abort",abort);try{await stopping;}catch(error){observe('unknown');reject(error);return;}observe('terminal');const err=cause||failure;err?reject(err):resolve({exitCode:code??1,stdout,stderr,outputTruncated});};
    child.once("error",cause=>finish(null,cause));child.once("close",code=>finish(code));
  });
}
module.exports={runProcess,killTree,canceled,OUTPUT_LIMIT};
