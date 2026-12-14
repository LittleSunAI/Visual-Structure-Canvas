"use strict";

const path=require("node:path");
const fs=require("node:fs");
const {EventEmitter}=require("node:events");
const {fork}=require("node:child_process");
const {WakeModelStore}=require("./wake-model-store");

const normalizeWakePhrase=value=>String(value||"").toLocaleLowerCase("ru-RU").replace(/ё/gu,"е").replace(/[^а-яa-z0-9\s]/gu," ").replace(/\s+/gu," ").trim();
function validateWakePhrase(value){
  const phrase=normalizeWakePhrase(value);
  if(!phrase||phrase.length>48||phrase.split(" ").length>5)throw Object.assign(new Error("Укажите короткое обращение: до пяти слов и 48 символов."),{code:"INVALID_WAKE_PHRASE"});
  return phrase;
}
function unpackedPath(source){return source.replace(/([\\/])app\.asar([\\/])/u,"$1app.asar.unpacked$2");}

class WakeService extends EventEmitter{
  constructor({modelPath=path.join(__dirname,"..","voice","models","vosk-model-small-ru-0.22"),workerPath,execPath,forkWorker=fork,openWakeRoot}={}){
    super();
    const bundledRoot=process.resourcesPath&&path.join(process.resourcesPath,"wake-runtime");
    const bundledNode=bundledRoot&&path.join(bundledRoot,"node.exe");
    const packaged=Boolean(process.versions.electron&&/[\\/]app\.asar[\\/]/u.test(__dirname));
    if(packaged&&!fs.existsSync(bundledNode))throw new Error("В комплекте Canvas отсутствует локальный запускатель распознавания речи.");
    this.modelPath=unpackedPath(modelPath);
    this.workerPath=workerPath||(packaged?path.join(bundledRoot,"wake-worker.js"):path.join(__dirname,"wake-worker.js"));
    this.execPath=execPath||(packaged?bundledNode:process.versions.electron?"node":process.execPath);
    this.openWakeRoot=openWakeRoot;
    this.models=openWakeRoot?new WakeModelStore(openWakeRoot):null;
    this.engine="vosk";
    this.worker=null;this.startPromise=null;this.mode="activity";this.phrase="";this.pausePhrase="";this.generation=0;this.pending=null;this.forkWorker=forkWorker;
  }
  async start({phrase="",pausePhrase="",mode="activity",engine="vosk",modelId="hey_jarvis",verification=false}={}){
    if(!["activity","wake","test","dictation"].includes(mode))throw new Error("Invalid wake mode.");
    if(engine!=="vosk"&&(engine!=="openwakeword"||mode!=="dictation"))throw new Error("Недопустимая модель пробуждения.");
    if(engine==="openwakeword"&&(!this.openWakeRoot||!fs.existsSync(path.join(this.openWakeRoot,"python","python.exe"))))
      throw new Error("OpenWakeWord не установлен в этом профиле Canvas.");
    if(mode!=="activity")phrase=validateWakePhrase(phrase);
    const model=engine==="openwakeword"?await this.models.resolve(modelId):null;
    if(model){phrase=model.phrase;if(model.personal&&!model.verified&&!verification)throw Error("Сначала проверьте распознавание нового обращения в настройках.");}
    if(pausePhrase)pausePhrase=validateWakePhrase(pausePhrase);
    if(this.startPromise)await this.startPromise;
    if(this.worker&&(this.engine!==engine||this.modelId!==model?.id||this.verification!==verification))await this.stop();
    if(this.worker)return this.setMode({phrase,pausePhrase,mode});
    this.phrase=phrase;this.pausePhrase=pausePhrase;this.mode=mode;this.engine=engine;this.modelId=model?.id;this.verification=verification;
    const openWake=engine==="openwakeword";
    const workerPath=openWake?path.join(path.dirname(this.workerPath),"openwakeword-worker.js"):this.workerPath;
    const worker=this.forkWorker(workerPath,[],{cwd:openWake?this.openWakeRoot:path.dirname(this.modelPath),execPath:this.execPath,execArgv:[],serialization:"json",windowsHide:true,stdio:["ignore","ignore","pipe","ipc"],...(openWake?{env:{...process.env,VSC_OPENWAKEWORD_ROOT:this.openWakeRoot}}:{})});
    let workerError="";
    worker.stderr?.on("data",chunk=>{workerError=(workerError+String(chunk)).slice(-2000);});
    this.worker=worker;
    const fail=error=>{if(this.worker!==worker)return;const boundary=this.boundary();this.pending?.reject(error);void this.stop();this.emit("event",{type:"stopped",...boundary,configuredPhrase:boundary.phrase,message:error.message});};
    worker.on("message",message=>{
      if(this.worker===worker&&message?.type==="owned-child"&&Number.isSafeInteger(message.pid)){worker.ownedChildPid=message.pid;return;}
      if(this.worker!==worker||message?.generation!==this.generation)return;
      if(message.type==="ready"||message.type==="mode-ready"){this.pending?.resolve(this.boundary());}
      else if(message.type==="error")fail(new Error(message.message));
      else if(!this.pending){
        const event={...message,mode:this.mode,configuredPhrase:this.phrase,modelId:this.modelId};
        if(message.type==="detected"&&this.verification&&model?.personal){
          void this.models.verify(model.id).then(()=>{if(this.worker===worker&&event.generation===this.generation)this.emit("event",event);}).catch(fail);
        }else this.emit("event",event);
      }
    });
    worker.on("error",fail);
    worker.on("exit",code=>fail(new Error(`Локальный распознаватель завершился: ${code}. ${workerError.trim()}`)));
    const operation=this.configure(worker,{type:"init",modelName:path.basename(this.modelPath),phrase,pausePhrase,mode,...(model?{modelPath:model.path,threshold:model.threshold}:{})});this.startPromise=operation;
    try{return await operation;}finally{if(this.startPromise===operation)this.startPromise=null;}
  }
  boundary(){return {ready:true,generation:this.generation,mode:this.mode,phrase:this.phrase};}
  configure(worker,message){
    this.pending?.reject(Object.assign(new Error("Режим распознавания изменился."),{code:"WAKE_SUPERSEDED"}));
    const generation=++this.generation;
    return new Promise((resolve,reject)=>{
      const finish=(callback,value)=>{if(this.pending?.generation!==generation)return;clearTimeout(timer);this.pending=null;callback(value);};
      // Cold model loading is not a mode ACK: disk/memory pressure can make
      // it slower, while switching an already loaded worker stays bounded.
      const startup=message.type==="init",timeoutMs=startup?60000:15000;
      const timer=setTimeout(()=>{if(this.worker!==worker)return;finish(reject,Object.assign(new Error(startup?"Локальная модель распознавания не загрузилась за 60 секунд.":"Локальный распознаватель не подтвердил режим за 15 секунд."),{code:startup?"WAKE_STARTUP_TIMEOUT":"WAKE_MODE_TIMEOUT"}));void this.stop();},timeoutMs);
      this.pending={generation,resolve:value=>finish(resolve,value),reject:error=>finish(reject,error)};
      try{worker.send({...message,generation});}catch(error){finish(reject,error);void this.stop();}
    });
  }
  async setMode({phrase=this.phrase,pausePhrase=this.pausePhrase,mode=this.mode}={}){
    if(!["activity","wake","test","dictation"].includes(mode))throw new Error("Invalid wake mode.");
    if(this.engine==="openwakeword"&&(mode!=="dictation"||phrase!==this.phrase))throw new Error("Для смены модели заново запустите распознавание.");
    if(mode!=="activity")phrase=validateWakePhrase(phrase);
    if(pausePhrase)pausePhrase=validateWakePhrase(pausePhrase);
    this.mode=mode;this.phrase=phrase;this.pausePhrase=pausePhrase;
    if(!this.worker)throw new Error("Локальный распознаватель не запущен.");
    return this.configure(this.worker,{type:"mode",phrase,pausePhrase,mode});
  }
  audio(payload){
    if(!this.worker||this.pending||!payload)return;
    if(["utterance-start","utterance-pass","utterance-end"].includes(payload.type)){
      if(Number.isSafeInteger(payload.utteranceId)&&payload.utteranceId>0)this.worker.send({type:payload.type,utteranceId:payload.utteranceId,generation:this.generation});
      return;
    }
    const data=payload.type==="audio"?payload.data:payload;
    if(!data||!Number.isInteger(data.byteLength)||data.byteLength>64000)return;
    this.worker.send({type:"audio",generation:this.generation,...(Number.isSafeInteger(payload.utteranceId)?{utteranceId:payload.utteranceId,gateOpen:payload.gateOpen===true}:{}),data:Buffer.from(data)});
  }
  async stop(){
    const worker=this.worker;this.worker=null;this.startPromise=null;this.pending?.reject(Object.assign(new Error("Распознавание остановлено."),{code:"WAKE_STOPPED"}));this.generation++;
    if(!worker)return;
    if(!worker.pid){if(worker.connected!==false)worker.disconnect();if(!worker.killed)worker.kill();return;}
    if(worker.exitCode!==null&&worker.exitCode!==undefined||worker.signalCode){if(worker.ownedChildPid)try{process.kill(worker.ownedChildPid);}catch(_){}return;}
    await new Promise(resolve=>{const timer=setTimeout(()=>{if(worker.ownedChildPid)try{process.kill(worker.ownedChildPid);}catch(_){}if(!worker.killed)worker.kill();},5000);worker.once("exit",()=>{clearTimeout(timer);resolve();});if(worker.connected!==false)worker.disconnect();else if(!worker.killed)worker.kill();});
  }
}

module.exports={WakeService,normalizeWakePhrase,validateWakePhrase};
