"use strict";
const fs=require("node:fs/promises"),path=require("node:path"),crypto=require("node:crypto");
const {spawn}=require("node:child_process"),{EventEmitter}=require("node:events");
const {inspectPcmWav}=require("../voice/wav"),{validateWakePhrase}=require("./wake-service");
// These variables are private to the owned child, never global Windows settings.
const childEnv=()=>({...process.env,PYTHONIOENCODING:"utf-8",OPENBLAS_NUM_THREADS:"1",OMP_NUM_THREADS:"1",MKL_NUM_THREADS:"1",NUMEXPR_NUM_THREADS:"1"});
class WakeTraining extends EventEmitter{
 constructor({root,models,timeoutMs=180000}={}){super();Object.assign(this,{root,models,timeoutMs});this.current={state:"idle"};this.child=null;this.token=0;this.persistence=Promise.resolve();this.restored=this.restore();}
 async restore(){
  if(!this.root)return;
  try{const file=path.join(this.root,"training-state.json"),stat=await fs.stat(file);if(stat.size>16000)return;const saved=JSON.parse(await fs.readFile(file,"utf8"));
   if(!["preparing","training","complete","failed","cancelled","interrupted"].includes(saved.state))return;
   this.current=saved;
   if(["preparing","training"].includes(saved.state))this.report({state:"interrupted",message:"Предыдущее обучение прервано. Запишите пять примеров заново. Выбранная модель сохранена."});
  }catch(error){if(error.code!=="ENOENT")this.current={state:"failed",message:"Не удалось прочитать состояние предыдущего обучения. Можно начать новую запись."};}
 }
 status(){return {...this.current};}
 report(patch){Object.assign(this.current,patch);const snapshot=this.status();this.emit("progress",snapshot);
  if(this.root)this.persistence=this.persistence.catch(()=>{}).then(async()=>{const file=path.join(this.root,"training-state.json"),temp=file+".tmp";await fs.mkdir(this.root,{recursive:true});await fs.writeFile(temp,JSON.stringify(snapshot));await fs.rename(temp,file);});
  void this.persistence.catch(()=>{});
 }
 async start({phrase,samples}={}){
  await this.restored;
  if(["preparing","training"].includes(this.current.state))throw Error("Обучение уже выполняется.");
  phrase=validateWakePhrase(phrase);
  if(!Array.isArray(samples)||samples.length!==5)throw Error("Нужно ровно 5 записей обращения.");
  if(samples.some(value=>(value?.byteLength??value?.length??Infinity)>100000))throw Error("Пример обращения слишком большой.");
  const wavs=samples.map(value=>inspectPcmWav(value,{maxDurationSeconds:3}));
  if(wavs.some(wav=>wav.durationSeconds<.2))throw Error("Один из примеров слишком короткий.");
  const id=crypto.randomUUID(),job=path.join(this.root,"training",id),token=++this.token;
  this.current={id,state:"preparing",percent:0,phrase};this.report({});
  try{
   await fs.mkdir(job,{recursive:true});
   for(let index=0;index<5;index++)await fs.writeFile(path.join(job,`${index}.wav`),wavs[index].buffer,{flag:"wx"});
   await fs.writeFile(path.join(job,"job.json"),JSON.stringify({phrase,samples:wavs.map((_,i)=>`${i}.wav`)}),{flag:"wx"});
   this.task=this.run(job,token).catch(error=>{if(token===this.token)this.report({state:"failed",message:String(error.message).slice(0,600)});});
   return this.status();
  }catch(error){this.report({state:"failed",message:error.message});throw error;}
 }
 async run(job,token){
  const deadline=Date.now()+this.timeoutMs;
  await require('./wake-training-fixtures').prepareWakeFixtures(job,{assertCurrent:()=>{if(token!==this.token||Date.now()>deadline)throw Error('Подготовка обучения отменена или превысила время.');}});
  if(token!==this.token)return;
  this.report({state:"training",percent:5});
  const bundled=process.resourcesPath&&path.join(process.resourcesPath,"wake-runtime","openwakeword-train.py");
  const script=/[\\/]app\.asar[\\/]/u.test(__dirname)?bundled:path.join(__dirname,"openwakeword-train.py");
  await this.process(path.join(this.root,"python","python.exe"),["-I","-B",script,this.root,job],job,token,deadline,true);
  if(token!==this.token)return;
  const quality=JSON.parse(await fs.readFile(path.join(job,"quality.json"),"utf8"));
  if(quality.recordedSamples!==5||!Array.isArray(quality.heldout)||quality.heldout.length!==5||quality.threshold>.9||quality.heldout.some(value=>value<quality.threshold))throw Error("Модель не прошла проверку качества.");
  const model=await this.models.add(job,this.current.phrase,quality);
  if(token===this.token)this.report({state:"complete",percent:100,model,message:"Обучение завершено. Проверьте распознавание перед сохранением."});
 }
 process(executable,args,cwd,token,deadline,progress=false){
  return new Promise((resolve,reject)=>{
   if(token!==this.token)return reject(Error("Обучение отменено."));
   const child=spawn(executable,args,{cwd,windowsHide:true,env:childEnv(),stdio:["ignore","pipe","pipe"]});this.child=child;
   let stderr="",stdout="",timedOut=false;
   // Both children have a bounded total lifetime and close is awaited after kill.
   const timer=setTimeout(()=>{timedOut=true;child.kill();},Math.max(1,deadline-Date.now()));
   child.stderr.on("data",chunk=>{stderr=(stderr+chunk).slice(-4000);});
   child.stdout.on("data",chunk=>{stdout+=chunk;let at;while((at=stdout.indexOf("\n"))>=0){const line=stdout.slice(0,at);stdout=stdout.slice(at+1);if(progress&&token===this.token)try{const event=JSON.parse(line);if(Number.isFinite(event.percent))this.report({percent:event.percent,stage:event.stage});}catch(_){}}if(stdout.length>8192)stdout=stdout.slice(-8192);});
   child.once("error",error=>{clearTimeout(timer);if(this.child===child)this.child=null;reject(error);});
   child.once("close",code=>{clearTimeout(timer);if(this.child===child)this.child=null;
    if(token!==this.token)return reject(Error("Обучение отменено."));
    if(timedOut)return reject(Error("Обучение не завершилось за три минуты. Предыдущая модель сохранена."));
    if(code!==0){const reason=stderr.split(/\r?\n/u).filter(Boolean).at(-1)||"Не удалось подготовить модель.";return reject(Error(reason.replace(/^(?:ValueError|RuntimeError):\s*/u,"")));}
    resolve();
   });
  });
 }
 async cancel(){
  ++this.token;const child=this.child;
  if(child){const closed=new Promise(resolve=>child.once("close",resolve));child.kill();await closed;}
  await this.task;this.task=null;
  if(["preparing","training"].includes(this.current.state))this.report({state:"cancelled",message:"Обучение отменено. Предыдущая модель сохранена."});
  await this.persistence.catch(()=>{});return this.status();
 }
}
module.exports={WakeTraining,childEnv};
