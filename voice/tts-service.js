"use strict";

const {spawn}=require("node:child_process");
const {existsSync}=require("node:fs");
const path=require("node:path");
const {installVoiceBundle}=require("./tts-installation");

const MODELS={
  piper:"ru_RU-denis-medium.onnx",
  silero:"v5_6_ru.pt"
};
const SYNTHESIS_TIMEOUT_MS=30000;
// Silero imports PyTorch and verifies and loads its model on the first request.
const SILERO_COLD_TIMEOUT_MS=60000;

class TtsService{
  constructor({dataRoot,workerPath}){
    this.root=path.join(dataRoot,"voice","tts");
    this.workerPath=workerPath;
    this.closed=false;this.generation=0;this.stops=new Set();
  }

  profile(provider,modelId="ru_RU-denis-medium"){
    if(!Object.hasOwn(MODELS,provider))throw new Error("Неизвестный движок озвучки.");
    if(provider==='piper'&&!require('./tts-voices').PIPER_MODELS.some(row=>row.id===modelId))throw Error('Неизвестная модель Piper.');
    const root=path.join(this.root,provider);
    return {
      python:path.join(this.root,"python","python.exe"),
      runtime:path.join(root,"runtime"),
      model:path.join(root,"models",provider==="piper"?modelId+".onnx":MODELS[provider])
    };
  }

  available(provider,modelId){
    const {python,runtime,model}=this.profile(provider,modelId);
    return [python,runtime,model,this.workerPath].every(file=>existsSync(file));
  }

  async install(selectFolder,onProgress){
    if(this.closed)throw Error("Canvas закрывается.");
    if(this.installation)throw Error("Установка комплекта уже выполняется.");
    const controller=new AbortController();
    this.installation=controller;
    try{
      const source=await selectFolder();
      if(!source)return false;
      controller.signal.throwIfAborted();
      await installVoiceBundle({source,destination:this.root,signal:controller.signal,onProgress});
      return true;
    }finally{this.installation=null;}
  }

  cancelInstallation(){this.installation?.abort();}

  async start(provider,modelId="ru_RU-denis-medium"){
    if(this.worker?.provider===provider&&this.worker?.modelId===modelId)return this.worker;
    const stopping=this.stop(),generation=this.generation;await stopping;if(this.closed||generation!==this.generation)throw Object.assign(Error('Озвучка отменена.'),{code:'TTS_CANCELLED'});
    if(!this.available(provider,modelId))throw new Error("Голосовой комплект не установлен.");
    const {python,runtime,model}=this.profile(provider,modelId);
    const child=spawn(python,["-I","-u","-X","utf8",this.workerPath,provider,runtime,model],{
      windowsHide:true,stdio:["pipe","pipe","pipe"],env:{...process.env,OMP_NUM_THREADS:"2",MKL_NUM_THREADS:"2"}
    });
    const worker={child,provider,modelId,buffer:"",request:null,warmedUp:false};
    this.worker=worker;
    const failed=error=>{
      if(this.worker===worker)void this.stop(error).catch(()=>{});
    };
    child.once("error",failed);
    child.once("exit",()=>failed(new Error("Движок озвучки завершился.")));
    child.stdin.on("error",failed);
    child.stderr.resume();
    child.stdout.setEncoding("utf8");
    child.stdout.on("data",chunk=>{
      if(this.worker!==worker)return;
      worker.buffer+=chunk;
      if(worker.buffer.length>16*1024*1024){
        failed(new Error("Движок вернул слишком длинную запись."));
        return;
      }
      let newline;
      while((newline=worker.buffer.indexOf("\n"))>=0){
        const line=worker.buffer.slice(0,newline);
        worker.buffer=worker.buffer.slice(newline+1);
        try{
          const result=JSON.parse(line),request=worker.request;
          if(!request)continue;
          worker.request=null;
          clearTimeout(request.timer);
          if(result.ok&&typeof result.wavBase64==="string"){
            worker.warmedUp=true;
            request.resolve(result.wavBase64);
          }
          else request.reject(new Error(result.error||"Не удалось озвучить текст."));
        }catch(error){failed(error);return;}
      }
    });
    return worker;
  }

  async synthesize({provider,text,speaker="xenia",modelId="ru_RU-denis-medium"}){
    if(this.closed)throw new Error("Canvas закрывается.");
    if(typeof text!=="string"||!text.trim()||text.length>4000)throw new Error("Для озвучки нужен текст до 4000 символов.");
    if(provider==='silero'&&!require('./tts-voices').SILERO_SPEAKERS.some(row=>row.id===speaker))throw Error('Неизвестный диктор Silero.');
    const worker=await this.start(provider,modelId);
    if(this.worker!==worker||this.closed)throw Object.assign(Error("Озвучка отменена."),{code:"TTS_CANCELLED"});
    if(worker.request)throw new Error("Движок уже озвучивает реплику.");
    const timeout=provider==="silero"&&!worker.warmedUp?SILERO_COLD_TIMEOUT_MS:SYNTHESIS_TIMEOUT_MS;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{
        if(this.worker===worker)void this.stop(new Error("Движок озвучки не ответил вовремя.")).catch(()=>{});
      },timeout);
      worker.request={resolve,reject,timer};
      worker.child.stdin.write(JSON.stringify({text,speaker})+"\n");
    });
  }

  stop(error=Object.assign(new Error('Озвучка остановлена.'),{code:'TTS_CANCELLED'})){
    this.generation++;const worker=this.worker;this.worker=null;
    if(!worker)return Promise.all([...this.stops]);clearTimeout(worker.request?.timer);worker.request?.reject(error);
    const child=worker.child;if(!child.pid||child.exitCode!==null||child.signalCode)return Promise.resolve();
    let timer,killTimer;const stopped=new Promise((resolve,reject)=>{const done=()=>{clearTimeout(timer);clearTimeout(killTimer);resolve();};child.once('exit',done);timer=setTimeout(()=>{child.kill();killTimer=setTimeout(()=>reject(Object.assign(Error('Завершение процесса озвучки не подтверждено.'),{code:'TTS_STOP_UNCONFIRMED'})),2000);},5000);child.kill();});
    this.stops.add(stopped);void stopped.finally(()=>this.stops.delete(stopped)).catch(()=>{});return stopped;
  }
  async dispose(){this.closed=true;this.cancelInstallation();await this.stop();}

}

module.exports={TtsService};
