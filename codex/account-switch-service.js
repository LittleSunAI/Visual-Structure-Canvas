const {EventEmitter}=require("events");
const fs=require("fs/promises");
const fsSync=require("fs");
const path=require("path");
const {randomUUID}=require("crypto");
const {spawn,execFile}=require("child_process");

const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const BROKER_HEARTBEAT_STALE_MS=45_000;
const ROTATION_TERMINAL_PHASES=new Set(["COMPLETED","FAILED"]);
const DEFAULT_STARTUP_RETRY_DELAYS_MS=Object.freeze([1_000,3_000,10_000]);
const FALLBACK_INTERVAL_MS=10*60*1000;
const LOW_LIMIT_THRESHOLD_PERCENT=0;
const MANAGED_SIGNAL_RETENTION_MS=60*60*1000;

function quotaInterruption(event){
  return ["usage_limit_exceeded","quota_exceeded","insufficient_quota","resource_exhausted"].includes(String(event?.errorCode||"").trim().toLowerCase());
}

function percentNumber(value){
  if(value===null||value===undefined||value==="")return NaN;
  return Number(value);
}

function exhaustedAccount(account){
  const short=percentNumber(account?.remaining),weekly=percentNumber(account?.weeklyRemaining);
  return Number.isFinite(short)&&short<=LOW_LIMIT_THRESHOLD_PERCENT||Number.isFinite(weekly)&&weekly<=LOW_LIMIT_THRESHOLD_PERCENT;
}

function processAlive(pid){
  if(!Number.isInteger(Number(pid))||Number(pid)<=0)return false;
  try{process.kill(Number(pid),0);return true;}catch(error){return false;}
}

function execFileResult(command,args,options={}){
  return new Promise((resolve,reject)=>execFile(command,args,options,(error,stdout)=>error?reject(error):resolve(String(stdout||""))));
}

async function inspectWindowsBrokerProcesses(managerRoot){
  if(process.platform!=="win32")return [];
  const executable=path.join(process.env.SystemRoot||"C:\\Windows","System32","WindowsPowerShell","v1.0","powershell.exe");
  const script=[
    "$ErrorActionPreference='Stop'",
    "$root=[IO.Path]::GetFullPath($env:VSC_BROKER_MANAGER_ROOT).TrimEnd('\\')",
    "$packed=[IO.Path]::GetFullPath((Join-Path $root 'dist\\CodexAccountManager.exe'))",
    "Get-CimInstance Win32_Process | ForEach-Object {",
    "  $cmd=[string]$_.CommandLine; $exe=[string]$_.ExecutablePath; $name=[string]$_.Name",
    "  $broker=$cmd -match '(?i)(?:^|\\s)--broker(?:\\s|$)'",
    "  $packedMatch=$broker -and $exe -and ([IO.Path]::GetFullPath($exe) -ieq $packed)",
    "  $pythonMatch=$broker -and $name -match '^(?i)pythonw?\\.exe$' -and $cmd.IndexOf($root,[StringComparison]::OrdinalIgnoreCase) -ge 0",
    "  if($packedMatch -or $pythonMatch){[pscustomobject]@{pid=[int]$_.ProcessId;name=$name;startedAt=[string]$_.CreationDate}|ConvertTo-Json -Compress}",
    "}"
  ].join("\n");
  const encoded=Buffer.from(script,"utf16le").toString("base64");
  const output=await execFileResult(executable,["-NoProfile","-NonInteractive","-EncodedCommand",encoded],{windowsHide:true,env:{...process.env,VSC_BROKER_MANAGER_ROOT:path.resolve(managerRoot)},timeout:10000});
  return output.split(/\r?\n/u).map(line=>line.trim()).filter(Boolean).map(line=>JSON.parse(line)).filter(item=>Number.isInteger(item.pid)&&item.pid>0&&item.pid!==process.pid);
}

class AccountSwitchService extends EventEmitter{
  constructor({connectionService,processManager,usageStatisticsService,chatService=null,managerRoot=null,appData=process.env.APPDATA,enabled=false,settingsPath=null,rotationStatePath=null,forceDisabled=false,beforeSwitch=null,afterSwitch=null,workExpected=null,launcherPath=null,testRemainingPercent=null,processInspector=null,processTerminator=null,stabilizationMs=1_000,startupRetryDelaysMs=DEFAULT_STARTUP_RETRY_DELAYS_MS,now=()=>Date.now()}){
    super();Object.assign(this,{connectionService,processManager,usageStatisticsService,chatService,enabled:Boolean(enabled)&&!forceDisabled,settingsPath,forceDisabled:Boolean(forceDisabled),beforeSwitch,afterSwitch,workExpected,launcherPath});
    this.managerRoot=managerRoot||process.env.VSC_ACCOUNT_MANAGER_ROOT||path.join(process.env.LOCALAPPDATA||require("node:os").homedir(),"CodexAccountManager");
    this.appDataRoot=appData||path.join(process.env.USERPROFILE||"", "AppData","Roaming");
    this.processInspector=processInspector||(()=>inspectWindowsBrokerProcesses(this.managerRoot));
    this.processTerminator=processTerminator||(pid=>process.kill(pid));
    this.rotationStatePath=rotationStatePath||(settingsPath?path.join(path.dirname(settingsPath),"account-switch-rotation.json"):null);
    this.stabilizationMs=Math.max(0,Number(stabilizationMs)||0);
    this.startupRetryDelaysMs=(Array.isArray(startupRetryDelaysMs)&&startupRetryDelaysMs.length?startupRetryDelaysMs:DEFAULT_STARTUP_RETRY_DELAYS_MS).map(value=>Math.max(0,Number(value)||0));
    this.now=now;
    this.protocolRoot=path.join(this.appDataRoot,"CodexAccountManager","broker");
    this.commandRoot=path.join(this.protocolRoot,"commands");this.responseRoot=path.join(this.protocolRoot,"responses");this.statePath=path.join(this.protocolRoot,"state.json");
    const envTestMode=process.env.VSC_ACCOUNT_SWITCH_TEST_MODE==="1";
    const envTestRemaining=envTestMode?Number(process.env.VSC_ACCOUNT_SWITCH_TEST_REMAINING_PERCENT):NaN;
    const requestedTestRemaining=testRemainingPercent===null||testRemainingPercent===undefined?envTestRemaining:Number(testRemainingPercent);
    this.testRemainingPercent=Number.isFinite(requestedTestRemaining)?Math.max(0,Math.min(100,requestedTestRemaining)):null;
    this.testRemainingUsed=false;
    this.inFlight=null;this.brokerStartPromise=null;this.lastHandledAt=0;this.lastGeneration=0;this.pendingCheckpoint=null;this.rotationState=null;this.pollTimer=null;this.fallbackTimer=null;this.lastMonitorAt=0;this.disposed=false;this.started=false;this.managedSignals=new Map();this.generationCoordinator=null;
    this.onTerminal=event=>{if(event?.managed===true&&quotaInterruption(event))return;this.handleInterruption({...event,terminal:true}).catch(error=>this.reportClientEvent("terminal-handler-failed",event,error));};
    this.onManagedProviderInterruption=event=>this.handleInterruption({...event,terminal:true,errorCode:"usage_limit_exceeded",managed:true}).catch(error=>this.reportClientEvent("managed-provider-interruption-handler-failed",event,error));
    this.onProcessExit=event=>{if(!event?.wasStopping)this.handleInterruption({status:"error",errorCode:"app_server_exit",error:`App Server exited (${event?.code??"unknown"})`}).catch(error=>this.reportClientEvent("process-exit-handler-failed",event,error));};
  }
  async initialize(){
    await this.loadSettings();
    if(!this.enabled){
      const cached=await this.readState()||{};
      const background=await this.shutdownExistingBroker().catch(error=>({backgroundProcessCount:null,backgroundProcesses:[],backgroundError:String(error?.message||error)}));
      return this.publicState({...cached,status:"disabled",...background});
    }
    return this.start();
  }
  async start(){
    if(this.disposed||!this.enabled)return this.publicState({status:"disabled",accounts:[]});
    if(this.started)return this.status();
    await fs.mkdir(this.commandRoot,{recursive:true});await fs.mkdir(this.responseRoot,{recursive:true});
    this.usageStatisticsService?.on("turn-terminal",this.onTerminal);this.chatService?.on("managed-provider-interruption",this.onManagedProviderInterruption);this.processManager?.on("exit",this.onProcessExit);
    const state=await this.ensureBroker(),generation=Number(state?.generation||0),durable=await this.readRotationState();
    this.rotationState=durable;
    if(durable&&Number.isFinite(Number(durable.lastCompletedGeneration)))this.lastGeneration=Number(durable.lastCompletedGeneration);
    else{this.lastGeneration=generation;await this.writeRotationState({schemaVersion:1,phase:"COMPLETED",txId:null,lastCompletedGeneration:generation,completedAt:new Date(this.now()).toISOString()});}
    await this.monitorCanvas(true).catch(error=>this.reportClientEvent("canvas-monitor-register-failed",null,error));
    this.pollTimer=setInterval(()=>this.pollGeneration().catch(error=>this.reportClientEvent("generation-poll-failed",null,error)),5000);this.pollTimer.unref?.();
    this.fallbackTimer=setInterval(()=>this.pollFallback().catch(error=>this.reportClientEvent("fallback-poll-failed",null,error)),FALLBACK_INTERVAL_MS);this.fallbackTimer.unref?.();this.started=true;
    const unfinished=durable&&!ROTATION_TERMINAL_PHASES.has(durable.phase),failedGeneration=durable?.phase==="FAILED"?Number(durable.targetGeneration||0):0;
    if((unfinished||generation>this.lastGeneration)&&generation!==failedGeneration)await this.rotateExternalGeneration(state,{reason:unfinished?"startup-recovery":"startup-generation-change",checkpoint:durable?.checkpoint||null});
    return this.publicState(state);
  }
  async loadSettings(){
    if(!this.settingsPath)return this.enabled;
    try{
      const value=JSON.parse(await fs.readFile(this.settingsPath,"utf8"));
      if(typeof value?.automaticSwitchingEnabled==="boolean")this.enabled=value.automaticSwitchingEnabled&&!this.forceDisabled;
    }catch(error){if(error?.code!=="ENOENT")throw error;}
    return this.enabled;
  }
  async saveSettings(){
    if(!this.settingsPath)return;
    await fs.mkdir(path.dirname(this.settingsPath),{recursive:true});
    const temporary=`${this.settingsPath}.${process.pid}.${randomUUID()}.tmp`;
    await fs.writeFile(temporary,JSON.stringify({schemaVersion:1,automaticSwitchingEnabled:this.enabled,updatedAt:new Date().toISOString()},null,2),"utf8");
    await fs.rename(temporary,this.settingsPath);
  }
  async readRotationState(){
    if(!this.rotationStatePath)return null;
    try{return JSON.parse(await fs.readFile(this.rotationStatePath,"utf8"));}catch(error){if(error?.code!=="ENOENT")throw error;return null;}
  }
  async writeRotationState(value){
    this.rotationState=value;
    if(!this.rotationStatePath)return value;
    await fs.mkdir(path.dirname(this.rotationStatePath),{recursive:true});
    const temporary=`${this.rotationStatePath}.${process.pid}.${randomUUID()}.tmp`;
    await fs.writeFile(temporary,JSON.stringify(value,null,2),"utf8");await fs.rename(temporary,this.rotationStatePath);return value;
  }
  async transitionRotation(phase,patch={}){
    const previous=this.rotationState||{};
    const next={...previous,...patch,schemaVersion:1,phase,updatedAt:new Date(this.now()).toISOString()};
    await this.writeRotationState(next);this.emit("rotation-event",{...next});
    this.emit("changed",this.publicState({status:phase.toLowerCase(),rotation:next}));return next;
  }
  async beginRotation({reason,external,targetGeneration=null,expectedAccount=null,checkpoint=null,manual=false,skipRecovery=false}){
    const txId=randomUUID(),startedAt=new Date(this.now()).toISOString(),oldPid=Number(this.processManager?.process?.pid||0)||null;
    return this.transitionRotation("PREPARING",{txId,reason,external:Boolean(external),manual:Boolean(manual),skipRecovery:Boolean(skipRecovery),oldPid,newPid:null,targetGeneration:Number(targetGeneration||0)||null,expectedAccount:expectedAccount||null,checkpoint:checkpoint||null,attempt:0,error:null,startedAt,lastCompletedGeneration:this.lastGeneration});
  }
  runExclusive(operation){
    if(this.inFlight)return this.inFlight;
    const core=Promise.resolve().then(operation),tracked=core.finally(()=>{if(this.inFlight===tracked)this.inFlight=null;});
    this.inFlight=tracked;return tracked;
  }
  setGenerationCoordinator(coordinator){
    if(coordinator!==null&&typeof coordinator!=="function")throw new TypeError("Account generation coordinator must be a function or null.");
    this.generationCoordinator=coordinator;return this;
  }
  coordinateGenerationSwitch(trigger,operation){
    if(!this.generationCoordinator)return operation({deferRecovery:false});
    return this.generationCoordinator({
      trigger,
      executeCredentialSwitch:()=>operation({deferRecovery:true}),
      afterAdmissionReopen:()=>this.resumePendingRecovery()
    });
  }
  async setEnabled(value){
    const next=Boolean(value)&&!this.forceDisabled;
    if(next===this.enabled){await this.saveSettings();return this.status();}
    this.enabled=next;await this.saveSettings();
    if(next)return this.start();
    const cached=await this.readState()||{};
    await this.stop();
    const background=await this.shutdownExistingBroker();
    const state=this.publicState({...cached,status:"disabled",...background});this.emit("changed",state);return state;
  }
  async stop(){
    if(this.pollTimer){clearInterval(this.pollTimer);this.pollTimer=null;}
    this.usageStatisticsService?.off("turn-terminal",this.onTerminal);this.chatService?.off("managed-provider-interruption",this.onManagedProviderInterruption);this.processManager?.off("exit",this.onProcessExit);
    if(this.started)await this.command("clear-canvas-monitor",{},5000).catch(()=>{});
    if(this.fallbackTimer){clearInterval(this.fallbackTimer);this.fallbackTimer=null;}
    this.started=false;this.pendingCheckpoint=null;
  }
  async ensureBroker(){
    const state=await this.readState();if(state?.pid&&processAlive(state.pid)&&Date.now()-Date.parse(state.heartbeatAt||0)<BROKER_HEARTBEAT_STALE_MS)return state;
    if(this.brokerStartPromise)return this.brokerStartPromise;
    this.brokerStartPromise=(async()=>{
      const current=await this.readState();if(current?.pid&&processAlive(current.pid)&&Date.now()-Date.parse(current.heartbeatAt||0)<BROKER_HEARTBEAT_STALE_MS)return current;
    const exe=path.join(this.managerRoot,"dist","CodexAccountManager.exe"),script=path.join(this.managerRoot,"app.py");
    let command,args;
    if(fsSync.existsSync(exe)){command=exe;args=["--broker"];}
    else if(fsSync.existsSync(script)){
      const pythonw=path.join(path.dirname(process.execPath),"pythonw.exe");
      command=fsSync.existsSync(pythonw)?pythonw:"pythonw.exe";args=[script,"--broker"];
    }else throw new Error(`Codex Account Manager не найден: ${this.managerRoot}`);
    const child=spawn(command,args,{cwd:this.managerRoot,detached:true,windowsHide:true,stdio:"ignore",env:{...process.env,APPDATA:this.appDataRoot}});child.unref();
    for(let attempt=0;attempt<180;attempt++){await wait(250);const next=await this.readState();if(next?.pid&&Date.now()-Date.parse(next.heartbeatAt||0)<BROKER_HEARTBEAT_STALE_MS)return next;}
    throw new Error("Фоновый модуль переключения аккаунтов не запустился.");
    })();
    try{return await this.brokerStartPromise;}finally{this.brokerStartPromise=null;}
  }
  async readState(){try{return JSON.parse(await fs.readFile(this.statePath,"utf8"));}catch(error){return null;}}
  async brokerProcesses(){
    const processes=await this.processInspector();
    return (Array.isArray(processes)?processes:[]).filter(item=>Number.isInteger(Number(item?.pid))&&Number(item.pid)>0).map(item=>({pid:Number(item.pid),name:String(item.name||"CodexAccountManager.exe"),startedAt:item.startedAt||null}));
  }
  async backgroundState(){
    try{const backgroundProcesses=await this.brokerProcesses();return {backgroundProcessCount:backgroundProcesses.length,backgroundProcesses,backgroundError:null};}
    catch(error){return {backgroundProcessCount:null,backgroundProcesses:[],backgroundError:String(error?.message||error)};}
  }
  async commandExisting(action,body={},timeoutMs=5000){
    const state=await this.readState();
    if(!state?.pid||!processAlive(Number(state.pid))||Date.now()-Date.parse(state.heartbeatAt||0)>=BROKER_HEARTBEAT_STALE_MS)return null;
    await fs.mkdir(this.commandRoot,{recursive:true});await fs.mkdir(this.responseRoot,{recursive:true});
    const id=randomUUID(),finalPath=path.join(this.commandRoot,`${id}.json`),tmp=`${finalPath}.tmp`,responsePath=path.join(this.responseRoot,`${id}.json`);
    await fs.writeFile(tmp,JSON.stringify({id,action,body,createdAt:new Date().toISOString()}),"utf8");await fs.rename(tmp,finalPath);
    const deadline=Date.now()+timeoutMs;
    while(Date.now()<deadline){try{const result=JSON.parse(await fs.readFile(responsePath,"utf8"));await fs.unlink(responsePath).catch(()=>{});if(!result.ok)throw new Error(result.error||"Команда фонового брокера не выполнена.");return result.result;}catch(error){if(error.code!=="ENOENT")throw error;}await wait(100);}
    return null;
  }
  async shutdownExistingBroker(){
    const before=await this.brokerProcesses();
    if(!before.length)return {backgroundProcessCount:0,backgroundProcesses:[],stoppedBackgroundProcesses:0};
    await this.commandExisting("clear-canvas-monitor",{},3000).catch(()=>null);
    await this.commandExisting("shutdown",{},3000).catch(()=>null);
    let remaining=before;
    for(let attempt=0;attempt<15;attempt++){await wait(100);remaining=await this.brokerProcesses();if(!remaining.length)break;}
    for(const item of remaining){try{await this.processTerminator(item.pid);}catch(error){if(processAlive(item.pid))throw error;}}
    if(remaining.length)await wait(250);
    const backgroundProcesses=await this.brokerProcesses();
    return {backgroundProcessCount:backgroundProcesses.length,backgroundProcesses,stoppedBackgroundProcesses:Math.max(0,before.length-backgroundProcesses.length)};
  }
  async stopBackgroundProcesses(){
    const cached=await this.readState()||{};
    this.enabled=false;await this.saveSettings();await this.stop();
    const background=await this.shutdownExistingBroker();
    const state=this.publicState({...cached,status:"disabled",...background});this.emit("changed",state);return state;
  }
  async command(action,body={},timeoutMs=180000){
    await this.ensureBroker();const id=randomUUID(),finalPath=path.join(this.commandRoot,`${id}.json`),tmp=`${finalPath}.tmp`;
    await fs.writeFile(tmp,JSON.stringify({id,action,body,createdAt:new Date().toISOString()}),"utf8");await fs.rename(tmp,finalPath);
    const responsePath=path.join(this.responseRoot,`${id}.json`),deadline=Date.now()+timeoutMs;
    while(Date.now()<deadline){try{const result=JSON.parse(await fs.readFile(responsePath,"utf8"));await fs.unlink(responsePath).catch(()=>{});if(!result.ok)throw new Error(result.error||"Команда переключения не выполнена.");return result.result;}catch(error){if(error.code!=="ENOENT")throw error;}await wait(150);}
    throw new Error(`Тайм-аут команды аккаунтов: ${action}`);
  }
  publicState(state){return {...(state||{}),enabled:this.enabled,automaticSwitchingEnabled:this.enabled,forceDisabled:this.forceDisabled,thresholdPercent:0,preferredMinimumPercent:50,managerRoot:this.managerRoot};}
  armTestRemainingPercent(value){
    const numeric=Number(value);
    if(!Number.isFinite(numeric))throw new TypeError("Test remaining percent must be numeric.");
    this.testRemainingPercent=Math.max(0,Math.min(100,numeric));
    this.testRemainingUsed=false;
    return {armed:true,remainingPercent:this.testRemainingPercent,oneShot:true};
  }
  async armTestLimit(value){
    if(!this.enabled)throw new Error("Account switching is disabled.");
    return this.command("arm-test-limit",{remainingPercent:value},10000);
  }
  async status(){
    const background=await this.backgroundState();
    if(!this.enabled)return this.publicState({...await this.readState(),status:"disabled",...background});
    return this.publicState({...await this.command("status",{},10000),...background});
  }
  async refresh(){
    const temporary=!this.enabled;
    const result=await this.command("refresh");
    const background=temporary?await this.shutdownExistingBroker():await this.backgroundState();
    const state=this.publicState({...result,status:temporary?"disabled":result.status,...background});this.emit("changed",state);return state;
  }
  async syncAccounts(){
    const temporary=!this.enabled;
    let result,background=null;
    try{result=await this.command("sync-accounts");}
    finally{if(temporary)background=await this.shutdownExistingBroker().catch(()=>({backgroundProcessCount:null,backgroundProcesses:[]}));}
    if(!background)background=await this.backgroundState();
    const state=this.publicState({...result,status:temporary?"disabled":result.status,...background});this.emit("changed",state);return state;
  }
  async openManager(){
    const exe=path.join(this.managerRoot,"dist","CodexAccountManager.exe"),script=path.join(this.managerRoot,"app.py");
    const command=fsSync.existsSync(exe)?exe:"pythonw.exe",args=fsSync.existsSync(exe)?[]:[script];
    const child=spawn(command,args,{cwd:this.managerRoot,detached:true,windowsHide:true,stdio:"ignore"});child.unref();return {opened:true};
  }
  async switchNow({deferRecovery=false}={}){
    const temporary=!this.enabled;
    try{return await this.performSwitch({reason:"manual",skipRecovery:false,deferRecovery},true);}
    finally{if(temporary)await this.shutdownExistingBroker();}
  }
  async reportClientEvent(event,context,error){
    if(!this.enabled)return null;
    const message=error?.message||error?.code||error?.name||(error?String(error):"client-error");
    return this.command("report-client-event",{event,reason:context?.errorCode||context?.status||null,error:message,details:context?.errorCode||context?.status||null},10000).catch(()=>null);
  }
  async monitorCanvas(force=false){
    if(!this.enabled||this.disposed||(!force&&Date.now()-this.lastMonitorAt<15000))return null;
    this.lastMonitorAt=Date.now();const expected=Boolean(await this.workExpected?.()),appServerPid=Number(this.processManager?.process?.pid||0)||null;
    return this.command("monitor-canvas",{pid:process.pid,launcher:this.launcherPath,appServerPid,workExpected:expected},10000);
  }
  async handleInterruption(event){
    if(this.disposed||!this.enabled)return null;
    const now=Date.now(),managedKey=event?.managed===true?[event.taskId,event.runId,event.turnId].filter(Boolean).join(":"):"";
    for(const [key,record] of this.managedSignals)if(now-record.at>MANAGED_SIGNAL_RETENTION_MS)this.managedSignals.delete(key);
    if(managedKey&&this.managedSignals.has(managedKey))return this.managedSignals.get(managedKey).promise;
    if(this.inFlight){
      if(!managedKey)return this.inFlight;
      const queued=this.inFlight.then(()=>{this.managedSignals.delete(managedKey);return this.handleInterruption(event);});this.managedSignals.set(managedKey,{at:now,promise:queued});return queued;
    }
    if(!managedKey&&now-this.lastHandledAt<1500)return null;
    this.lastHandledAt=now;const operation=this.runExclusive(()=>this.evaluateAndMaybeSwitchCore(event));
    if(managedKey)this.managedSignals.set(managedKey,{at:now,promise:operation});
    return operation;
  }
  async evaluateAndMaybeSwitch(event){return this.runExclusive(()=>this.evaluateAndMaybeSwitchCore(event));}
  async evaluateAndMaybeSwitchCore(event){
    const reason=event?.errorCode==="usage_limit_exceeded"?"usage_limit_exceeded":event?.errorCode||event?.status||"interrupted";
    const manualStop=event?.errorCode==="turn_interrupted"||event?.status==="stopped"&&event?.manual===true;
    const statistics=this.usageStatisticsService?.getState?.(event?.projectRoot||null,event?.threadId||null);
    const rateLimit=statistics?.shortRateLimit||{};
    const weeklyRateLimit=statistics?.weeklyRateLimit||{};
    let remainingPercent=percentNumber(rateLimit.remainingPercent);
    const weeklyRemainingPercent=percentNumber(weeklyRateLimit.remainingPercent);
    let updatedAt=rateLimit.updatedAt||null;
    let stale=Boolean(rateLimit.stale||weeklyRateLimit.stale);
    const syntheticLowLimit=Boolean(event?.terminal===true&&this.testRemainingPercent!==null&&!this.testRemainingUsed);
    if(syntheticLowLimit){remainingPercent=this.testRemainingPercent;updatedAt=new Date().toISOString();stale=false;this.testRemainingUsed=true;}
    const evaluation=await this.command("evaluate",{reason,terminal:Boolean(event?.terminal),remainingPercent:Number.isFinite(remainingPercent)?remainingPercent:null,weeklyRemainingPercent:Number.isFinite(weeklyRemainingPercent)?weeklyRemainingPercent:null,updatedAt,stale,synthetic:syntheticLowLimit});
    if(!evaluation.switchRequired){this.notify();return {switched:false,evaluation};}
    const trigger=event?.managed===true?{projectRoot:event?.projectRoot||null,taskId:event?.taskId||null,runId:event?.runId||null,threadId:event?.threadId||null,turnId:event?.turnId||null,errorCode:reason,error:event?.error||null}:null;
    return this.coordinateGenerationSwitch({source:"automatic",reason,request:trigger},({deferRecovery=false}={})=>this.performSwitchCore({reason,skipRecovery:manualStop || event?.managed !== true,trigger,deferRecovery},manualStop));
  }
  async performSwitch(options,manual){return this.runExclusive(()=>this.performSwitchCore(options,manual));}
  async switchToAccount(accountId,{deferRecovery=false}={}){
    const selected=String(accountId||"").trim();
    if(!selected)throw new Error("Не выбран аккаунт для переключения.");
    const current=await this.readState();
    if(String(current?.activeAccountId||"")===selected){
      const account=(current.accounts||[]).find(item=>item.id===selected)||null;
      return {switched:false,alreadyActive:true,account,generation:Number(current?.generation||this.lastGeneration)};
    }
    const temporary=!this.enabled;
    try{return await this.performSwitch({reason:"manual-selected",accountId:selected,skipRecovery:false,deferRecovery},true);}
    finally{if(temporary)await this.shutdownExistingBroker();}
  }
  async performSwitchCore({reason,accountId=null,skipRecovery=false,trigger=null,deferRecovery=false},manual){
    let checkpoint=null;
    try{
      checkpoint=skipRecovery||deferRecovery?null:await this.beforeSwitch?.({reason,manual,trigger});this.pendingCheckpoint=checkpoint||null;
      const transaction=await this.beginRotation({reason,external:false,checkpoint,manual,skipRecovery});
      const switched=await this.command(accountId?"switch-to":"switch-best",{reason,manual,...(accountId?{accountId}: {})});
      if(!switched.switched){
        await this.transitionRotation("WAITING_FOR_RESET",{waiting:true,nextRefreshAt:switched.nextRefreshAt||null});
        this.emit("changed",this.publicState({status:"waiting-for-reset",...switched,rotation:this.rotationState}));return switched;
      }
      await this.transitionRotation("STOPPING",{waiting:false,nextRefreshAt:null,targetGeneration:Number(switched.generation||0)||null,expectedAccount:switched.account||null,brokerCommitted:true});
      await this.connectionService.stop();
      await this.transitionRotation("SWITCHING",{brokerCommitted:true});
      return await this.activateGeneration(switched,checkpoint,{reason,manual,skipRecovery,deferRecovery,oldPid:transaction.oldPid});
    }catch(error){
      if(error?.code==="ACCOUNT_SWITCH_CHECKPOINT_FAILED"&&error.checkpoint){checkpoint=error.checkpoint;this.pendingCheckpoint=checkpoint;this.pendingRecovery={reason,manual,checkpoint,switched:{switched:false},verifiedAccount:null};}
      if(this.rotationState?.phase!=="FAILED")await this.failRotation(error);throw error;
    }
  }
  async rotateExternalGeneration(state,{reason="broker-generation-change",checkpoint=null}={}){
    const providerGeneration=Number(state?.generation||0);
    return this.runExclusive(()=>this.coordinateGenerationSwitch({source:"codex-account-manager",reason,providerGeneration},()=>this.rotateExternalGenerationCore(state,{reason,checkpoint})));
  }
  async rotateExternalGenerationCore(state,{reason="broker-generation-change",checkpoint=null}={}){
    const generation=Number(state?.generation||0);
    if(!generation||generation<=this.lastGeneration)return {switched:false,generation,ignored:true};
    const expectedAccount=(state.accounts||[]).find(item=>item.id===state.activeAccountId)||null;
    let recoveryCheckpoint=checkpoint||this.pendingCheckpoint||null;
    if(!recoveryCheckpoint&&reason==="broker-generation-change"&&!this.generationCoordinator)recoveryCheckpoint=await this.beforeSwitch?.({reason,manual:false,trigger:null})||null;
    this.pendingCheckpoint=recoveryCheckpoint||null;
    const transaction=await this.beginRotation({reason,external:true,targetGeneration:generation,expectedAccount,checkpoint:recoveryCheckpoint});
    try{
      await this.transitionRotation("STOPPING");
      await this.connectionService.stop();
      await this.transitionRotation("SWITCHING",{brokerCommitted:true});
      return await this.activateGeneration({switched:true,generation,account:expectedAccount},recoveryCheckpoint,{reason,manual:false,skipRecovery:false,deferRecovery:Boolean(this.generationCoordinator),oldPid:transaction.oldPid});
    }catch(error){await this.failRotation(error);throw error;}
  }
  verifyAccount(expected,account){
    const actualEmail=String(account?.email||"").toLowerCase(),actualId=String(account?.accountId||account?.account_id||"").toLowerCase();
    if(expected.email&&actualEmail&&expected.email.toLowerCase()!==actualEmail)throw new Error("App Server запустился не под выбранным аккаунтом.");
    if(expected.accountId&&actualId&&expected.accountId.toLowerCase()!==actualId)throw new Error("App Server подтвердил другой account id.");
    return account;
  }
  async activateGeneration(switched,checkpoint=this.pendingCheckpoint,{reason="broker-switch",manual=false,skipRecovery=false,deferRecovery=false,oldPid=null}={}){
    let account=null,lastError=null,newPid=null;
    for(let attempt=0;attempt<this.startupRetryDelaysMs.length;attempt++){
      const delayMs=this.startupRetryDelaysMs[attempt];
      await this.transitionRotation("STARTING",{attempt:attempt+1,retryDelayMs:delayMs,targetGeneration:Number(switched.generation||0),expectedAccount:switched.account||null});
      await wait(delayMs);
      try{
        await this.connectionService.ensureReady();newPid=Number(this.processManager?.process?.pid||0)||null;
        if(oldPid&&newPid===oldPid)throw new Error("Codex App Server не заменил старый PID.");
        await this.transitionRotation("VERIFYING",{newPid});
        account=await this.connectionService.ensureAuthenticated({forceRefresh:true});this.verifyAccount(switched.account||{},account);
        const limits=await this.usageStatisticsService?.readRateLimits?.({reason:"account-switch",force:true});
        if(this.usageStatisticsService?.readRateLimits&&!limits)throw new Error("Новый App Server не подтвердил лимиты аккаунта.");
        lastError=null;break;
      }catch(error){
        lastError=error;this.emit("rotation-event",{...this.rotationState,event:"attempt-failed",attempt:attempt+1,error:String(error?.message||error)});
        await this.connectionService.stop().catch(()=>{});
      }
    }
    if(lastError){await this.failRotation(lastError);throw lastError;}
    await this.transitionRotation("STABILIZING",{newPid,verifiedAccountId:account?.accountId||account?.account_id||null,stabilizationMs:this.stabilizationMs});
    await wait(this.stabilizationMs);
    const current=this.processManager?.process;
    if(!current||current.exitCode!==null||Number(current.pid)!==newPid){const error=new Error("Новый Codex App Server завершился во время стабилизации.");await this.failRotation(error);throw error;}
    this.lastGeneration=Number(switched.generation||0);await this.chatService?.handleAccountGenerationChange?.(this.lastGeneration);
    if(!skipRecovery&&checkpoint&&deferRecovery)this.pendingRecovery={reason,manual,checkpoint,switched,verifiedAccount:account};
    else if(!skipRecovery&&checkpoint){await this.afterSwitch?.({reason,manual,checkpoint,switched,verifiedAccount:account});this.pendingCheckpoint=null;this.command("disarm-canvas-recovery",{},10000).catch(error=>this.reportClientEvent("recovery-disarm-failed",null,error));}
    else this.pendingCheckpoint=null;
    await this.transitionRotation("COMPLETED",{lastCompletedGeneration:this.lastGeneration,completedAt:new Date(this.now()).toISOString(),error:null});
    this.emit("account-switched",{...switched,verifiedAccount:account,txId:this.rotationState?.txId,oldPid,newPid});await this.notify();return {...switched,verifiedAccount:account,oldPid,newPid};
  }
  async resumePendingRecovery(){
    const pending=this.pendingRecovery;
    if(!pending)return {status:"none"};
    this.pendingRecovery=null;
    try{
      const result=await this.afterSwitch?.(pending);
      this.pendingCheckpoint=null;
      this.command("disarm-canvas-recovery",{},10000).catch(error=>this.reportClientEvent("recovery-disarm-failed",null,error));
      await this.transitionRotation(this.rotationState?.phase==="FAILED"&&pending.switched?.switched===false?"FAILED":"COMPLETED",{recoveryStatus:"completed",recoveryError:null});
      return {status:"completed",result:result??null};
    }catch(error){
      this.pendingCheckpoint=null;
      await this.transitionRotation(this.rotationState?.phase==="FAILED"&&pending.switched?.switched===false?"FAILED":"COMPLETED",{recoveryStatus:"failed",recoveryError:String(error?.message||error)});
      this.emit("rotation-error",{...this.rotationState,error:String(error?.message||error),recoveryFailed:true});
      return {status:"failed",error:String(error?.message||error)};
    }
  }
  async failRotation(error){
    if(this.rotationState?.phase==="FAILED")return this.rotationState;
    await this.transitionRotation("FAILED",{failedAt:new Date(this.now()).toISOString(),error:String(error?.message||error)});
    this.emit("rotation-error",{...this.rotationState});
  }
  async pollGeneration(){
    if(this.disposed)return null;
    await this.monitorCanvas().catch(error=>{this.reportClientEvent("canvas-monitor-update-failed",null,error);return null;});
    const state=await this.readState(),generation=Number(state?.generation||0);
    if(generation<=this.lastGeneration)return;
    if(this.rotationState?.phase==="FAILED"&&Number(this.rotationState.targetGeneration||0)===generation)return {switched:false,generation,ignored:true,reason:"failed-generation"};
    return this.rotateExternalGeneration(state);
  }
  async pollFallback(){
    if(this.disposed||!this.enabled||this.inFlight)return null;
    if(Boolean(await this.workExpected?.()))return {skipped:true,reason:"managed-work-active"};
    const resetAt=Date.parse(this.rotationState?.nextRefreshAt||"");
    if(this.rotationState?.phase==="WAITING_FOR_RESET"&&Number.isFinite(resetAt)&&resetAt>this.now())return {skipped:true,reason:"waiting-for-reset",nextRefreshAt:this.rotationState.nextRefreshAt};
    return this.runExclusive(async()=>{
      if(Boolean(await this.workExpected?.()))return {skipped:true,reason:"managed-work-started"};
      const state=await this.command("refresh",{},180000),active=(state?.accounts||[]).find(item=>String(item?.id||"")===String(state?.activeAccountId||""));
      const remaining=percentNumber(active?.remaining),weeklyRemaining=percentNumber(active?.weeklyRemaining);
      if(!exhaustedAccount(active)){await this.notify();return {switched:false,remaining,weeklyRemaining};}
      return this.coordinateGenerationSwitch({source:"automatic",reason:"fallback-low-limit"},()=>this.performSwitchCore({reason:"fallback-low-limit",skipRecovery:true},false));
    });
  }
  async notify(){const state=await this.readState(),value=this.publicState({...state,rotation:this.rotationState});this.emit("changed",value);return value;}
  async dispose(){this.disposed=true;await this.stop();}
}

module.exports={AccountSwitchService};
