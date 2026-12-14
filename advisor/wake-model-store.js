"use strict";
const fs=require("node:fs/promises"),path=require("node:path"),crypto=require("node:crypto");
const BUILTINS=[
 {id:"hey_jarvis",phrase:"hey jarvis",name:"Hey Jarvis",file:"hey_jarvis_v0.1.onnx"},
 {id:"alexa",phrase:"alexa",name:"Alexa",file:"alexa_v0.1.onnx"},
 {id:"hey_mycroft",phrase:"hey mycroft",name:"Hey Mycroft",file:"hey_mycroft_v0.1.onnx"},
 {id:"hey_rhasspy",phrase:"hey rhasspy",name:"Hey Rhasspy",file:"hey_rhasspy_v0.1.onnx"}
];
const personalId=value=>/^personal-[a-f0-9-]{36}$/u.test(value);
class WakeModelStore{
 constructor(root){this.root=root;this.writes=Promise.resolve();}
 async personal(){
  try{
   const file=path.join(this.root,"personal-models.json"),stat=await fs.stat(file);
   if(stat.size>128*1024)throw Error("Список моделей слишком большой.");
   const rows=JSON.parse(await fs.readFile(file,"utf8"));
   if(!Array.isArray(rows)||rows.some(row=>!personalId(row.id)||typeof row.phrase!=="string"||row.phrase.length>48))throw Error("Некорректный список моделей.");
   return rows;
  }catch(error){if(error.code==="ENOENT")return [];throw error;}
 }
 async list(){
  const known=await Promise.all(BUILTINS.map(async row=>({...row,available:await fs.access(path.join(this.root,"site/openwakeword/resources/models",row.file)).then(()=>true,()=>false),verified:true})));
  return [...known,...(await this.personal()).map(row=>({...row,name:row.phrase,available:true,personal:true}))];
 }
 async resolve(id="hey_jarvis"){
  const known=BUILTINS.find(row=>row.id===id);
  if(known)return {...known,path:path.join(this.root,"site/openwakeword/resources/models",known.file),threshold:.5,verified:true};
  const row=(await this.personal()).find(row=>row.id===id);
  if(!row)throw Error("Выбранная модель обращения недоступна.");
  const file=path.join(this.root,"personal",row.id,"model.onnx");
  const raw=await fs.readFile(file);
  if(crypto.createHash("sha256").update(raw).digest("hex")!==row.sha256)throw Error("Файл модели обращения изменился. Выполните обучение заново.");
  if(!(row.threshold>=.5&&row.threshold<=.95))throw Error("Некорректный порог модели.");
  return {...row,path:file,personal:true};
 }
 update(change){
  const operation=this.writes.catch(()=>{}).then(async()=>{
   const rows=await change(await this.personal()),file=path.join(this.root,"personal-models.json"),temp=file+"."+crypto.randomUUID()+".tmp";
   await fs.mkdir(this.root,{recursive:true});
   const serialized=JSON.stringify(rows,null,2);if(Buffer.byteLength(serialized)>128*1024)throw Error("Список личных моделей заполнен.");
   await fs.writeFile(temp,serialized,{flag:"wx"});
   await fs.rename(temp,file);
  });
  this.writes=operation;return operation;
 }
 async add(job,phrase,quality){
  const id="personal-"+crypto.randomUUID(),destination=path.join(this.root,"personal",id);
  await fs.mkdir(destination,{recursive:true});
  const raw=await fs.readFile(path.join(job,"model.onnx"));
  await fs.writeFile(path.join(destination,"model.onnx"),raw,{flag:"wx"});
  await fs.writeFile(path.join(destination,"quality.json"),JSON.stringify(quality,null,2),{flag:"wx"});
  const row={id,phrase,threshold:quality.threshold,sha256:crypto.createHash("sha256").update(raw).digest("hex"),createdAt:new Date().toISOString(),verified:false};
  await this.update(rows=>[...rows,row]);
  return row;
 }
 async verify(id){
  if(!personalId(id))return;
  await this.resolve(id);
  await this.update(rows=>rows.map(row=>row.id===id?{...row,verified:true,verifiedAt:new Date().toISOString()}:row));
 }
}
module.exports={WakeModelStore,BUILTINS};
