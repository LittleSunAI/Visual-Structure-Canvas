"use strict";

const path = require("node:path");
const {spawn} = require("node:child_process");
const {randomUUID}=require("node:crypto"),{stopOwnedCommandTree}=require("./process-tree-stop");

function inside(root, candidate) {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

class MethodRunner {
  constructor({grantService, networkGuard = null, httpAdapter = null, visualAdapter = null, spawnImpl = spawn, stopProcessTree=stopOwnedCommandTree, maxOutputBytes = 1024 * 1024} = {}) {
    this.grantService = grantService;
    this.networkGuard = networkGuard;
    this.httpAdapter = httpAdapter;
    this.visualAdapter = visualAdapter;
    this.spawnImpl = spawnImpl;
    this.maxOutputBytes = maxOutputBytes;
    this.stopProcessTree=stopProcessTree;this.active=new Map();
  }

  availability() {
    return {
      "static-read":{available:true},
      command:{available:Boolean(this.networkGuard?.denyDirectEgressProof),supportsServices:false,reason:this.networkGuard?.denyDirectEgressProof?null:"direct-egress-isolation-unavailable"},
      http:{available:Boolean(this.httpAdapter?.denyDnsRebindingProof),supportsServices:false,reason:this.httpAdapter?.denyDnsRebindingProof?null:"dns-rebinding-proof-unavailable"},
      visual:{available:Boolean(this.visualAdapter?.capture),supportsServices:false,reason:this.visualAdapter?.capture?null:"visual-capture-unavailable"}
    };
  }

  async run({projectRoot, session, plan, grant, specification}) {
    const method = String(specification?.method || "");
    const capabilities = [method];
    this.grantService.assertMatches(grant, {sessionId:session.sessionId, generation:session.generation, scopeHash:session.reviewedScope?.hash || session.scope.hash, planHash:plan.hash, capabilities, endpoints:specification.endpoints || [], dataClasses:[specification.dataClass || "synthetic"], sideEffects:specification.sideEffects || [], mode:session.mode});
    if (method === "http") {
      if (!this.httpAdapter) throw Object.assign(new Error("HTTP evidence broker is unavailable."), {code:"METHOD_BLOCKED"});
      return this.httpAdapter.run(specification, grant);
    }
    if (method === "visual") {
      if (!this.visualAdapter) throw Object.assign(new Error("Visual scenario adapter is unavailable."), {code:"METHOD_BLOCKED"});
      return this.visualAdapter.run({...specification,projectRoot}, grant);
    }
    if (method !== "command") throw Object.assign(new Error("Unsupported executable method."), {code:"METHOD_BLOCKED"});
    if (!Array.isArray(specification.argv) || !specification.argv.length || specification.argv.some(value => typeof value !== "string" || value.includes("\0"))) throw Object.assign(new Error("Command method requires structured argv."), {code:"INVALID_METHOD_SPEC"});
    const cwd = path.resolve(projectRoot, specification.cwd || ".");
    if (!inside(projectRoot, cwd)) throw Object.assign(new Error("Method cwd escapes project root."), {code:"INVALID_METHOD_CWD"});
    if (specification.network !== "forbidden" && !this.networkGuard) throw Object.assign(new Error("Address-bound network enforcement is unavailable."), {code:"METHOD_BLOCKED"});
    if (specification.network === "forbidden" && !this.networkGuard?.denyDirectEgressProof) throw Object.assign(new Error("Direct network denial cannot be proven."), {code:"METHOD_BLOCKED"});
    return this.runProcess(specification.argv, cwd, specification,{projectId:String(session.projectId),sessionId:String(session.sessionId)});
  }

  async stopSession(projectId,sessionId){
    const owned=[...this.active.values()].filter(entry=>entry.projectId===String(projectId)&&entry.sessionId===String(sessionId));
    await Promise.all(owned.map(entry=>entry.stop("user")));return {requested:owned.length};
  }
  runProcess(argv, cwd, specification,identity={}) {
    return new Promise((resolve, reject) => {
      const child = this.spawnImpl(argv[0], argv.slice(1), {cwd, shell:false, windowsHide:true, detached:process.platform!=="win32",env:{PATH:process.env.PATH, SystemRoot:process.env.SystemRoot, TEMP:specification.tempDirectory || process.env.TEMP}});
      const operationId=randomUUID(),chunks = {stdout:[], stderr:[]}; let size = 0, limited = false, timedOut = false,aborted=false,settled=false,closed=false,stopPromise=null,closeResolve;
      const closeProof=new Promise(resolve=>{closeResolve=resolve;});
      const unknown=error=>Object.assign(error,{nativeEffectUnknown:true,nativeProcessId:child.pid||null,code:error.code||"PROJECT_CHECK_PROCESS_STOP_UNCONFIRMED"});
      const stop=reason=>{
        if(reason==="timeout")timedOut=true;else aborted=true;
        if(closed)return closeProof;
        if(!stopPromise)stopPromise=(async()=>{
          try{
            await this.stopProcessTree(child);
            let timer;try{await Promise.race([closeProof,new Promise((_resolve,reject)=>{timer=setTimeout(()=>reject(new Error("Команда ещё не подтвердила закрытие.")),2000);})]);}finally{clearTimeout(timer);}
          }catch(error){if(!settled){settled=true;clearTimeout(timeout);reject(unknown(error));}throw unknown(error);}
        })();
        stopPromise.catch(()=>{});return stopPromise;
      };
      this.active.set(operationId,{...identity,child,stop,closeProof});
      const capture = name => data => { if (limited) return; const value = Buffer.from(data); size += value.length; if (size > this.maxOutputBytes) { limited = true; return; } chunks[name].push(value); };
      child.stdout?.on("data", capture("stdout")); child.stderr?.on("data", capture("stderr"));
      const timeout = setTimeout(() => void stop("timeout").catch(()=>{}), Math.max(1, Number(specification.timeoutMs) || 120000));
      child.once("error",error=>{if(settled)return;settled=true;clearTimeout(timeout);this.active.delete(operationId);reject(error);});
      child.once("close",async(code,signal)=>{
        closed=true;closeResolve();clearTimeout(timeout);
        try{await stopPromise;}catch(_){return;}
        this.active.delete(operationId);if(settled)return;settled=true;
        if(aborted){reject(Object.assign(new Error("Проверочная команда остановлена."),{code:"OPERATION_STOPPED"}));return;}
        resolve({code,signal,timedOut,outputLimited:limited,stdout:Buffer.concat(chunks.stdout).toString("utf8"),stderr:Buffer.concat(chunks.stderr).toString("utf8")});
      });
    });
  }
}

module.exports = {MethodRunner, inside};
