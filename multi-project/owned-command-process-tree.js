"use strict";
const {execFile}=require("node:child_process"),{terminateWindowsProcessTree}=require("../codex/process-manager");
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function readWindowsProcessIdentities({timeoutMs=10000}={}){
 return new Promise((resolve,reject)=>execFile('powershell.exe',['-NoProfile','-NonInteractive','-Command','Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CreationDate | ConvertTo-Json -Compress'],{windowsHide:true,timeout:Math.max(1,timeoutMs),maxBuffer:1024*1024},(error,output)=>{if(error)return reject(error);try{const rows=[].concat(JSON.parse(output)||[]);if(rows.length>20000||rows.some(row=>!Number.isSafeInteger(row.ProcessId)||!Number.isSafeInteger(row.ParentProcessId)))throw Error('Invalid native Windows process identity snapshot.');resolve(rows);}catch(cause){reject(cause);}}));
}
async function ownedProcessesAlive(owned,original,{probe=pid=>process.kill(pid,0),readWindows=readWindowsProcessIdentities}={}){
 let nativeRows=null;const alive=[];
 for(const pid of owned){try{probe(pid);alive.push(pid);}catch(error){if(error.code==='ESRCH')continue;if(error.code!=='EPERM')throw error;
   // Windows may deny kill(pid,0) for a terminated handle. EPERM itself is
   // never proof of exit: require an independent native identity observation.
   nativeRows??=await readWindows();const current=nativeRows.find(row=>row.ProcessId===pid),before=original.find(row=>row.ProcessId===pid);
   if(!current)continue;if(before?.CreationDate&&current.CreationDate&&String(before.CreationDate)!==String(current.CreationDate))continue;alive.push(pid);
  }}return alive;
}
async function stopOwnedCommandTree(child){
 if(!child?.pid)return;
 if(process.platform!=="win32"){
  try{process.kill(-child.pid,"SIGKILL");}catch(error){if(error.code!=="ESRCH")throw error;}return;
 }
 const rows=await readWindowsProcessIdentities();
 const owned=new Set([Number(child.pid)]);for(let changed=true;changed;){changed=false;for(const row of [].concat(rows||[]))if(owned.has(Number(row.ParentProcessId))&&!owned.has(Number(row.ProcessId))){owned.add(Number(row.ProcessId));changed=true;}}
 let failure;try{await terminateWindowsProcessTree(child.pid,10000);}catch(error){failure=error;}
 const deadline=Date.now()+5000;let alivePids=[...owned];for(let attempt=0;attempt<50&&Date.now()<deadline;attempt++){alivePids=await ownedProcessesAlive(owned,rows,{readWindows:()=>readWindowsProcessIdentities({timeoutMs:Math.max(1,deadline-Date.now())})});if(!alivePids.length)return;await wait(Math.min(100,Math.max(0,deadline-Date.now())));}
 const error=failure||Object.assign(new Error("Не подтверждено прекращение дерева проверочной команды."),{code:"PROJECT_CHECK_PROCESS_STOP_UNCONFIRMED"});
 error.processStopEvidence={rootPid:Number(child.pid),ownedPids:[...owned],alivePids,snapshot:rows,rootExitCode:child.exitCode,rootSignalCode:child.signalCode};throw error;
}
module.exports={stopOwnedCommandTree,ownedProcessesAlive};
