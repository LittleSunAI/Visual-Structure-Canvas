"use strict";
const {spawn}=require("node:child_process");
const {realpathSync}=require("node:fs");
const path=require("node:path");
const {stopOwnedCommandTree}=require("../multi-project/owned-command-process-tree");
function inside(root,candidate){const relative=path.relative(path.resolve(root),path.resolve(candidate));return relative===""||(!relative.startsWith("..")&&!path.isAbsolute(relative));}
const killTree=pid=>stopOwnedCommandTree({pid});
const windowsShell=()=>process.env.ComSpec||"C:\\Windows\\System32\\cmd.exe";
const MAX_WINDOWS_CWD=259;

class CleanupProcessRunner{
 constructor({spawnImpl=spawn,maxOutputBytes=2*1024*1024,stopTree=stopOwnedCommandTree}={}){Object.assign(this,{spawnImpl,maxOutputBytes,stopTree});this.active=new Map();}
 run({root,argv,cwd=".",timeoutMs=180000,signal=null,operationId=`process-${Date.now()}`}){
  if(!Array.isArray(argv)||!argv.length||argv.some(value=>typeof value!=="string"||value.includes("\0")))throw Object.assign(Error("Команда проверки должна быть передана структурированным argv."),{code:"INVALID_CLEANUP_COMMAND"});
  if(signal?.aborted)return Promise.reject(Object.assign(Error("Команда очистки остановлена до запуска."),{code:"OPERATION_STOPPED"}));
  if(this.active.has(operationId))throw Object.assign(Error("Прежняя проверочная команда ещё не остановлена."),{code:"CLEANUP_PROCESS_ALREADY_RUNNING"});
  const directory=path.resolve(root,cwd);if(!inside(root,directory))throw Object.assign(Error("Рабочий каталог команды выходит за проект."),{code:"CLEANUP_COMMAND_ESCAPE"});
  let executable=argv[0],args=argv.slice(1);
  if(process.platform==="win32"&&/\.(?:cmd|bat)$/iu.test(executable)){
   if(argv.some(value=>/[\r\n&|<>^%!"]/u.test(value)))throw Object.assign(Error("Команда проверки содержит недопустимые для cmd символы."),{code:"INVALID_CLEANUP_COMMAND"});
   executable=windowsShell();args=["/d","/s","/c",argv.map(value=>/\s/u.test(value)?'"'+value+'"':value).join(" ")];
  }
  if(process.platform==='win32'&&directory.length>MAX_WINDOWS_CWD){
   return this.#runWithShortDirectory({directory,executable,args,signal,timeoutMs,operationId});
  }
  return this.#runCommand({executable,args,directory,timeoutMs,signal,operationId});
 }
 async #runWithShortDirectory({directory,executable,args,signal,timeoutMs,operationId}){
  const start=Date.now(),budget=Math.max(1,Number(timeoutMs)||180000),shell=windowsShell();
  // The built-in command only returns an alias. The actual check still uses
  // the supplied argv and runs in the same physical directory.
  const lookup=await this.#runCommand({executable:shell,args:['/d','/u','/v:off','/c','for %I in ("%VSC_CLEANUP_DIRECTORY_INPUT%") do @echo(%~sI'],
   directory:path.dirname(shell),timeoutMs:Math.min(budget,3000),signal,operationId,encoding:'utf16le',
   windowsVerbatimArguments:true,env:{...process.env,VSC_CLEANUP_DIRECTORY_INPUT:directory}});
  if(lookup.aborted||signal?.aborted)throw Object.assign(Error('Команда очистки остановлена до запуска.'),{code:'OPERATION_STOPPED'});
  const shortDirectory=lookup.stdout.trim(),remaining=budget-(Date.now()-start);
  let sameDirectory=false;
  if(lookup.code===0&&!lookup.outputLimited&&!lookup.timedOut&&path.isAbsolute(shortDirectory)&&shortDirectory.length<=MAX_WINDOWS_CWD){
   try{sameDirectory=realpathSync.native(shortDirectory)===realpathSync.native(directory);}catch(_){}
  }
  if(!sameDirectory||remaining<=0)throw Object.assign(Error('Windows не удалось открыть длинный рабочий путь для команды проверки.'),{code:'CLEANUP_LONG_WORKING_DIRECTORY'});
  return this.#runCommand({executable,args,directory:shortDirectory,timeoutMs:remaining,signal,operationId});
 }
 #runCommand({executable,args,directory,timeoutMs,signal,operationId,encoding='utf8',windowsVerbatimArguments=false,env={...process.env}}){
  return new Promise((resolve,reject)=>{
   const child=this.spawnImpl(executable,args,{cwd:directory,shell:false,windowsHide:true,detached:process.platform!=="win32",windowsVerbatimArguments,env}),chunks={stdout:[],stderr:[]};
   let size=0,limited=false,timedOut=false,aborted=false,finished=false,rootClosed=false,stopPromise=null,stopFailure=null,closedResolve;
   const closed=new Promise(yes=>{closedResolve=yes;}),record={child,closed,kill:()=>stop("abort")};
   const stop=reason=>{
    if(reason==="timeout")timedOut=true;else aborted=true;
    if(finished&&!this.active.has(operationId))return closed;
    if(!stopPromise){
     stopPromise=Promise.resolve().then(()=>this.stopTree(child)).then(async()=>{
      if(!rootClosed)await new Promise((yes,no)=>{const deadline=setTimeout(()=>no(Error("Корневой процесс не подтвердил закрытие.")),10000);closed.then(()=>{clearTimeout(deadline);yes();});});
      stopFailure=null;if(this.active.get(operationId)===record)this.active.delete(operationId);
     }).catch(error=>{stopPromise=null;stopFailure=Object.assign(Error("Не подтверждена остановка дерева очистки: "+error.message),{code:"CLEANUP_PROCESS_STOP_UNCONFIRMED",operationId,pid:child.pid,nativeEffectUnknown:true,cause:error});throw stopFailure;});
    }
    return stopPromise;
   };
   this.active.set(operationId,record);
   const capture=name=>data=>{if(limited)return;const value=Buffer.from(data);size+=value.length;if(size>this.maxOutputBytes){limited=true;return;}chunks[name].push(value);};
   child.stdout?.on("data",capture("stdout"));child.stderr?.on("data",capture("stderr"));
   const onAbort=()=>void stop("abort").catch(()=>{}),timer=setTimeout(()=>void stop("timeout").catch(()=>{}),Math.max(1,Number(timeoutMs)||180000));
   const cleanup=()=>{clearTimeout(timer);signal?.removeEventListener("abort",onAbort);};
   child.once("error",error=>{if(finished)return;finished=true;cleanup();rootClosed=true;closedResolve();if(this.active.get(operationId)===record)this.active.delete(operationId);reject(error);});
   child.once("close",async(code,terminationSignal)=>{
    rootClosed=true;closedResolve();if(finished)return;finished=true;cleanup();
    try{await stopPromise;if(stopFailure)throw stopFailure;}catch(error){reject(error);return;}
    if(this.active.get(operationId)===record)this.active.delete(operationId);
    resolve({operationId,code,signal:terminationSignal,timedOut,aborted,outputLimited:limited,stdout:Buffer.concat(chunks.stdout).toString(encoding),stderr:Buffer.concat(chunks.stderr).toString(encoding)});
   });
   signal?.addEventListener("abort",onAbort,{once:true});if(signal?.aborted)onAbort();
  });
 }
 async stop(operationId){const current=this.active.get(String(operationId));if(!current)return {stopped:false};await current.kill();return {stopped:true};}
 async stopAll(){await Promise.all([...this.active.values()].map(item=>item.kill()));return {stopped:true,count:this.active.size};}
}
module.exports={CleanupProcessRunner,killTree,inside};
