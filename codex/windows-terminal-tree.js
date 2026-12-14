"use strict";
const {execFile}=require('node:child_process');
const {terminateWindowsProcessTree}=require('./process-manager');

function validPid(pid){if(!Number.isSafeInteger(pid)||pid<=0||pid===process.pid)throw new Error('Invalid native terminal OS PID.');return pid;}
function powershell(body){return new Promise((resolve,reject)=>execFile('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(`$ErrorActionPreference='Stop'; ${body}`,'utf16le').toString('base64')],{windowsHide:true,timeout:10000,maxBuffer:1024*1024},(error,stdout)=>{if(error)return reject(error);try{resolve(JSON.parse(stdout.trim()));}catch(error){reject(error);}}));}
function identities(value){if(!Array.isArray(value)||value.some(p=>!Number.isSafeInteger(p.pid)||p.pid<=0||!/^\d{10,20}$/u.test(p.startTicks)))throw new Error('Invalid terminal process identities.');return value;}
function encoded(value){return Buffer.from(JSON.stringify(value),'utf8').toString('base64');}

// Only descendants of the OS PID returned by the addressed native terminal
// API are selected. Creation times prevent a recycled PID becoming an owner.
async function captureWindowsTerminalTree(pid){
 validPid(pid);
 return identities(await powershell(`$all=@(Get-CimInstance Win32_Process); $root=$all|Where-Object ProcessId -eq ${pid}; $found=@(); if($root){$pending=@($root); while($pending.Count){$next=@(); foreach($p in $pending){$found+=@{pid=[int]$p.ProcessId;startTicks=$p.CreationDate.ToUniversalTime().Ticks.ToString()}; $next+=@($all|Where-Object {$_.ParentProcessId -eq $p.ProcessId -and $_.CreationDate -ge $p.CreationDate})};$pending=$next}}; ConvertTo-Json -InputObject @($found) -Compress`));
}
async function livingWindowsTerminalProcesses(value){
 identities(value);if(!value.length)return [];
 const data=encoded(value);
 return identities(await powershell(`$wanted=ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${data}'))); $live=@(); foreach($w in $wanted){$p=Get-CimInstance Win32_Process -Filter ('ProcessId='+[int]$w.pid);if($p -and $p.CreationDate.ToUniversalTime().Ticks.ToString() -eq $w.startTicks){$live+=@{pid=[int]$p.ProcessId;startTicks=$w.startTicks}}};ConvertTo-Json -InputObject @($live) -Compress`));
}
async function stopWindowsTerminalProcesses(value){
 identities(value);
 // A native interrupt can already have removed the parent. In that case the
 // captured, still matching descendants must drain too, not be forgotten.
 for(const item of value){validPid(item.pid);if((await livingWindowsTerminalProcesses([item])).length)await terminateWindowsProcessTree(item.pid,5000);}
 const deadline=Date.now()+5000;
 do{if(!(await livingWindowsTerminalProcesses(value)).length)return;await new Promise(resolve=>setTimeout(resolve,50));}while(Date.now()<deadline);
 throw Object.assign(new Error('Native terminal Windows tree is still running.'),{code:'NATIVE_STOP_UNCONFIRMED'});
}
module.exports={captureWindowsTerminalTree,livingWindowsTerminalProcesses,stopWindowsTerminalProcesses};
