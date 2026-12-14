"use strict";
const fs=require("node:fs/promises"),path=require("node:path"),{spawn,execFile}=require("node:child_process");
const {terminateWindowsProcessTree}=require("../codex/process-manager");
const stopped=()=>Object.assign(new Error("Проверка остановлена пользователем."),{code:"LOGGING_STOPPED"});
async function stopWindowsTree(pid){
  // taskkill can fail after killing a parent because its descendants already
  // exited. Confirm actual captured PIDs; never parse localized error pixels.
  const rows=await new Promise((resolve,reject)=>execFile('powershell.exe',['-NoProfile','-NonInteractive','-Command','Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId | ConvertTo-Json -Compress'],{windowsHide:true,timeout:10000,maxBuffer:1024*1024},(cause,text)=>{if(cause){reject(cause);return;}try{resolve(JSON.parse(text));}catch(error){reject(error);}}));
  const ids=new Set([Number(pid)]);for(let changed=true;changed;){changed=false;for(const row of [].concat(rows||[]))if(ids.has(Number(row.ParentProcessId))&&!ids.has(Number(row.ProcessId))){ids.add(Number(row.ProcessId));changed=true;}}
  let failure;try{await terminateWindowsProcessTree(pid,10000);}catch(cause){failure=cause;}
  const alive=id=>{try{process.kill(id,0);return true;}catch(cause){if(cause.code==='ESRCH')return false;throw cause;}};
  for(let attempt=0;attempt<50;attempt++){if(![...ids].some(alive))return;await new Promise(resolve=>setTimeout(resolve,100));}
  throw failure||Error('Дочерний процесс проверочной команды остался активен.');
}
async function projectCommands(root,signal,{timeouts={test:90000,build:120000}}={}){
  if(signal?.aborted)throw stopped();let pkg;
  try{pkg=JSON.parse(await fs.readFile(path.join(root,"package.json"),"utf8"));}catch(cause){if(cause.code==="ENOENT")return [{script:null,code:null,outcome:"not-configured",output:"В проекте нет package.json с проверочными командами."}];throw Object.assign(new Error(`Не прочитан package.json: ${cause.message}`),{code:"LOGGING_PACKAGE_INVALID"});}
  const scripts=["test","build"].filter(name=>typeof pkg.scripts?.[name]==="string"&&!/no test specified/i.test(pkg.scripts[name]));
  if(!scripts.length)return [{script:null,code:null,outcome:"not-configured",output:"Команды test/build не настроены."}];
  const results=[];
  for(const script of scripts){
    if(signal?.aborted)throw stopped();
    const result=await new Promise((resolve,reject)=>{
      const windows=process.platform==="win32",command=windows?(process.env.ComSpec||"cmd.exe"):"npm",args=windows?["/d","/s","/c",`npm run ${script}`]:["run",script];
      const child=spawn(command,args,{cwd:root,windowsHide:true,stdio:["ignore","pipe","pipe"],shell:false,detached:!windows});
      let output="",reason=null,stopPromise=null,closed=false;
      const collect=chunk=>{output=(output+chunk.toString()).slice(-12000);};child.stdout.on("data",collect);child.stderr.on("data",collect);
      const stop=kind=>{
        if(closed||stopPromise)return;reason=kind;
        stopPromise=(async()=>{if(windows)await stopWindowsTree(child.pid);else{try{process.kill(-child.pid,"SIGKILL");}catch(cause){if(cause.code!=="ESRCH")throw cause;}}})();
        // The close handler awaits this promise before releasing its caller.
        stopPromise.catch(()=>{});
      };
      const abort=()=>stop("aborted"),timer=setTimeout(()=>stop("timeout"),timeouts[script]??(script==="test"?90000:120000));
      signal?.addEventListener("abort",abort,{once:true});if(signal?.aborted)abort();
      const cleanup=()=>{closed=true;clearTimeout(timer);signal?.removeEventListener("abort",abort);};
      child.once("error",cause=>{cleanup();resolve({script,code:-1,outcome:"unavailable",output:cause.message});});
      child.once("close",async(code,exitSignal)=>{
        cleanup();try{await stopPromise;}catch(cause){reject(Object.assign(new Error(`Не подтверждена остановка дерева проверки: ${cause.message}`),{code:"LOGGING_PROCESS_STOP_FAILED"}));return;}
        if(reason==="aborted"){reject(stopped());return;}
        resolve({script,code:reason?-1:code===null?-1:code,outcome:reason||(exitSignal?"interrupted":code===0?"passed":"failed"),exitSignal:exitSignal||null,output});
      });
    });results.push(result);
  }
  return results;
}
module.exports={projectCommands};
