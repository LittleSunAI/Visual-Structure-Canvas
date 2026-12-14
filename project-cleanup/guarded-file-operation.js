"use strict";
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto'),{spawn,execFile}=require('node:child_process');
const {relativePolicyPath}=require('./path-policy');
function helperPath(){
 const parts=path.resolve(__dirname,'../tools/cleanup-safe-file.exe').split(path.sep),archive=parts.lastIndexOf('app.asar');
 if(archive>=0)parts[archive]='app.asar.unpacked';return parts.join(path.sep);
}
const stopped=()=>Object.assign(new Error('Перенос очистки остановлен.'),{code:'OPERATION_STOPPED'});
function reservedPaths(relative){const nonce=crypto.randomUUID().replaceAll('-','');return {holdingPath:relative+'.cleanup-held.'+nonce,preparedPath:relative+'.cleanup-prepared.'+nonce};}
async function guardedFileOperation({root,relative,beforeHash,afterHash,blob=null,action=afterHash?'write':'delete',restorePath=null,holdingPath,preparedPath,signal=null,onReady=async()=>{}}){
 if(process.platform!=='win32')throw Object.assign(new Error('Защищённый перенос очистки поддержан только для испытанного Windows NTFS.'),{code:'CLEANUP_FILESYSTEM_UNSUPPORTED'});
 if(signal?.aborted)throw stopped();
 relative=relativePolicyPath(relative);holdingPath=relativePolicyPath(holdingPath);preparedPath=relativePolicyPath(preparedPath);
 if(!['write','delete','discard','restore'].includes(action))throw new Error('Invalid guarded operation');
 if(restorePath)restorePath=relativePolicyPath(restorePath);
 const helper=helperPath();try{await fs.access(helper);}catch(error){throw Object.assign(new Error('Не найден штатный помощник защищённого переноса очистки.'),{code:'CLEANUP_NATIVE_HELPER_MISSING',cause:error});}
 return new Promise((resolve,reject)=>{
  const child=spawn(helper,[path.resolve(root),relative,beforeHash||'absent',action,restorePath||blob||'',afterHash||'',holdingPath,preparedPath],{windowsHide:true,shell:false,stdio:['pipe','pipe','pipe']});
  let stdout='',stderr='',pending='',ready=false,go=false,primaryError=null,settled=false;
  const timer=setTimeout(()=>{primaryError=Object.assign(new Error('Файловый помощник не подтвердил завершение; требуется диагностика журнала.'),{code:'CLEANUP_NATIVE_TIMEOUT'});child.kill();},60000);
  const abort=()=>{if(!go){primaryError=stopped();child.stdin.end();}};
  signal?.addEventListener('abort',abort,{once:true});
  child.stdin.on('error',error=>{if(!primaryError)primaryError=error;});
  child.stderr.on('data',data=>{stderr=(stderr+data).slice(-16384);});
  child.stdout.on('data',data=>{
   const chunk=data.toString('utf8');stdout=(stdout+chunk).slice(-16384);pending+=chunk;
   while(pending.includes('\n')){
    const index=pending.indexOf('\n'),line=pending.slice(0,index).trim();pending=pending.slice(index+1);
    if(line.startsWith('READY ')){
     if(ready){primaryError=Object.assign(new Error('Повторная готовность файлового помощника.'),{code:'CLEANUP_NATIVE_PROTOCOL'});child.stdin.end();continue;}ready=true;
     const startTicks=line.slice(6);if(!/^\d+$/u.test(startTicks)){primaryError=Object.assign(new Error('Неверное подтверждение процесса переноса.'),{code:'CLEANUP_NATIVE_PROTOCOL'});child.stdin.end();continue;}
     void Promise.resolve().then(async()=>{
      await onReady({pid:child.pid,startTicks,helperPath:helper});
      if(primaryError||signal?.aborted)throw primaryError||stopped();
      go=true;child.stdin.end('GO\n');
     }).catch(error=>{primaryError=error;child.stdin.end();});
    }
   }
  });
  const finish=()=>{settled=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);};
  child.once('error',error=>{if(settled)return;finish();reject(primaryError||error);});
  child.once('close',code=>{
   if(settled)return;finish();
   if(primaryError)return reject(primaryError);
   if(code!==0||!go||!stdout.trim().endsWith('DONE'))return reject(Object.assign(new Error('Защищённая файловая операция не завершена: '+stderr.trim()),{code:stderr.includes('CONTENT_CONFLICT')?'CLEANUP_SOURCE_CHANGED':'CLEANUP_FILE_OPERATION_REFUSED',exitCode:code,diagnostic:stderr.trim()}));
   resolve({completed:true,pid:child.pid});
  });
  if(signal?.aborted)abort();
 });
}
async function nativeProcessRunning(record){
 if(record==null)return false;
 if(!path.isAbsolute(record.helperPath||'')||path.basename(record.helperPath).toLowerCase()!=='cleanup-safe-file.exe')throw Object.assign(Error('Original native helper path is unconfirmed.'),{code:'CLEANUP_NATIVE_PROCESS_UNCONFIRMED'});
 // A retained helper may belong to the previous installed build. Probe its
 // captured executable, never substitute this build's own helper location.
 return ownWorkerProcessRunning({pid:record.pid,startTicks:record.startTicks,executablePath:record.helperPath});
}

async function ownWorkerProcessReadonly(){
 if(process.platform!=='win32')throw Object.assign(Error('Native worker identity requires the supported Windows runtime.'),{code:'CLEANUP_FILESYSTEM_UNSUPPORTED'});
 const result=await helperQuery(['--owner-process-info',String(process.pid)]),match=/^OWNER ([0-9]+) ([0-9]+) ([A-Za-z0-9+/=]+)$/u.exec(result);if(!match||Number(match[1])!==process.pid)throw Object.assign(Error('Native worker identity was not confirmed.'),{code:'CLEANUP_NATIVE_PROCESS_UNCONFIRMED'});const executablePath=Buffer.from(match[3],'base64').toString('utf8');if(path.resolve(executablePath).toLowerCase()!==path.resolve(process.execPath).toLowerCase())throw Object.assign(Error('Native worker executable changed.'),{code:'CLEANUP_NATIVE_PROCESS_UNCONFIRMED'});return {pid:process.pid,startTicks:match[2],executablePath};
}
async function ownWorkerProcessRunning(record){
 if(!Number.isSafeInteger(record?.pid)||record.pid<1||!/^\d+$/u.test(record.startTicks||'')||!path.isAbsolute(record.executablePath||''))throw Object.assign(Error('Native worker identity is incomplete.'),{code:'CLEANUP_NATIVE_PROCESS_UNCONFIRMED'});const result=await helperQuery(['--owner-process-status',String(record.pid),record.startTicks,Buffer.from(record.executablePath,'utf8').toString('base64')]);if(!['RUNNING','EXITED'].includes(result))throw Object.assign(Error('Native worker observation is incomplete.'),{code:'CLEANUP_NATIVE_PROCESS_UNCONFIRMED'});return result==='RUNNING';
}
function helperQuery(args){return new Promise((resolve,reject)=>execFile(helperPath(),args,{windowsHide:true,timeout:10000,maxBuffer:32768,encoding:'utf8'},(error,stdout)=>{if(error)return reject(Object.assign(Error('Native worker observation is unavailable.'),{code:'CLEANUP_NATIVE_PROCESS_UNCONFIRMED',cause:error}));resolve(stdout.trim());}));}
module.exports={guardedFileOperation,reservedPaths,nativeProcessRunning,helperPath,ownWorkerProcessReadonly,ownWorkerProcessRunning};
