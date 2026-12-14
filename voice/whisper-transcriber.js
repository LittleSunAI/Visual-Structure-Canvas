"use strict";

const fs=require("fs/promises");
const path=require("path");
const os=require("os");
const {spawn,execFile}=require("child_process");
const {randomUUID}=require("crypto");

class WhisperTranscriber{
  constructor({runtimeDirectory,modelManager,spawnImpl=spawn,timeoutMs=10*60*1000}={}){
    this.runtimeDirectory=path.resolve(runtimeDirectory);this.modelManager=modelManager;this.spawn=spawnImpl;this.timeoutMs=timeoutMs;
  }
  executable(){return path.join(this.runtimeDirectory,"whisper-cli.exe");}
  async commandLineModelPath(modelPath){
    const resolved=path.resolve(modelPath);if(process.platform!=="win32"||/^[\x00-\x7f]+$/u.test(resolved))return resolved;
    const script=["$ErrorActionPreference='Stop'","$fso=New-Object -ComObject Scripting.FileSystemObject","$fso.GetFile($env:VSC_WHISPER_MODEL_PATH).ShortPath"].join(";");
    const encoded=Buffer.from(script,"utf16le").toString("base64"),powershell=path.join(process.env.SystemRoot||"C:\\Windows","System32","WindowsPowerShell","v1.0","powershell.exe");
    const shortPath=await new Promise((resolve,reject)=>execFile(powershell,["-NoProfile","-NonInteractive","-EncodedCommand",encoded],{windowsHide:true,timeout:15000,env:{...process.env,VSC_WHISPER_MODEL_PATH:resolved}},(error,stdout)=>error?reject(new Error("Windows не смогла подготовить путь к модели Whisper.")):resolve(String(stdout||"").trim())));
    if(!shortPath||!/^[\x00-\x7f]+$/u.test(shortPath))throw new Error("Путь к модели Whisper содержит кириллицу, а короткие имена Windows недоступны.");return shortPath;
  }
  async transcribe({wavPath,modelId,language="ru",glossary="",signal}={}){
    const executable=this.executable();
    await fs.access(executable).catch(()=>{throw Object.assign(Error("Локальный движок Whisper отсутствует в установленной версии Canvas."),{code:"VOICE_LOCAL_RUNTIME_MISSING"});});
    const modelPath=await this.commandLineModelPath(await this.modelManager.verify(modelId)),outputBase=path.join(path.dirname(wavPath),`transcript-${randomUUID()}`),outputPath=`${outputBase}.txt`;
    const args=["-m",modelPath,"-f",path.resolve(wavPath),"-l",language==="auto"?"auto":"ru","-t",String(Math.max(2,Math.min(8,os.cpus()?.length||4))),"-otxt","-of",outputBase,"-nt","-np"];
    const prompt=String(glossary||"").replace(/[\r\n<>]/gu," ").trim().slice(0,1000);if(prompt)args.push("--prompt",prompt);
    try{
      await new Promise((resolve,reject)=>{
        let settled=false,stderr="";
        const child=this.spawn(executable,args,{cwd:this.runtimeDirectory,windowsHide:true,shell:false,stdio:["ignore","ignore","pipe"]});
        const finish=(error)=>{if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener?.("abort",abort);error?reject(error):resolve();};
        const abort=()=>{child.kill();finish(Object.assign(new Error("Распознавание отменено."),{name:"AbortError"}));};
        const timer=setTimeout(()=>{child.kill();finish(Object.assign(Error("Локальное распознавание превысило допустимое время."),{code:"VOICE_LOCAL_TIMEOUT"}));},this.timeoutMs);timer.unref?.();
        child.stderr?.on("data",chunk=>{if(stderr.length<65536)stderr+=chunk.toString("utf8").slice(0,65536-stderr.length);});
        child.once("error",error=>finish(new Error(`Не удалось запустить Whisper: ${error.code||"ошибка запуска"}.`)));
        child.once("exit",code=>finish(code===0?null:new Error(`Whisper завершился с кодом ${code??"unknown"}.`)));
        if(signal?.aborted)return abort();signal?.addEventListener?.("abort",abort,{once:true});
      });
      const text=String(await fs.readFile(outputPath,"utf8")).replace(/^\uFEFF/u,"").trim();if(!text)throw Object.assign(Error("Whisper не распознал речь в записи."),{code:"VOICE_LOCAL_EMPTY"});return {text};
    }finally{await fs.rm(outputPath,{force:true}).catch(()=>{});}
  }
}

module.exports={WhisperTranscriber};
