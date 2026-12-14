"use strict";

const fs=require("node:fs/promises");
const path=require("node:path");
const {createReadStream,createWriteStream}=require("node:fs");
const {createHash}=require("node:crypto");
const {Transform}=require("node:stream");
const {pipeline}=require("node:stream/promises");

// This lock identifies the exact tested Windows CPU bundle. The source
// folder may be anywhere, but an arbitrary manifest may not install code.
const approvedManifest="ab8bce12f91b1369229321b31735029508984138dd5010c9caa7eb5b3003579c";
const manifestName="runtime-manifest.json";
const digest=bytes=>createHash("sha256").update(bytes).digest("hex");

async function installVoiceBundle({source,destination,signal,onProgress=()=>{},manifestHash=approvedManifest}){
  const origin=await fs.realpath(source);
  const manifestPath=path.join(origin,manifestName);
  const manifestStat=await fs.lstat(manifestPath);
  if(!manifestStat.isFile()||manifestStat.size>5*1024*1024)throw Error("Манифест комплекта озвучки недоступен.");
  const raw=await fs.readFile(manifestPath);
  if(digest(raw)!==manifestHash)throw Error("Эта папка не содержит проверенный комплект озвучки Canvas.");
  const {files}=JSON.parse(raw);
  const total=files.reduce((sum,file)=>sum+file.bytes,0);
  await fs.mkdir(path.dirname(destination),{recursive:true});
  const parent=await fs.realpath(path.dirname(destination));
  const target=path.join(parent,path.basename(destination));
  if(await fs.lstat(target).then(()=>true,error=>{if(error.code==="ENOENT")return false;throw error;}))
    throw Error("Комплект озвучки уже установлен. Его файлы сохранены.");
  const disk=await fs.statfs(parent);
  if(disk.bavail*disk.bsize<total+64*1024*1024)throw Error("Недостаточно места для комплекта озвучки.");
  const stage=await fs.mkdtemp(path.join(parent,"tts-install-"));
  let copied=0;
  try{
    onProgress({copied,total});
    for(let offset=0;offset<files.length;offset+=12){
      signal?.throwIfAborted();
      const results=await Promise.allSettled(files.slice(offset,offset+12).map(async file=>{
        const sourceFile=path.resolve(origin,file.path),targetFile=path.resolve(stage,file.path);
        if(!sourceFile.startsWith(origin+path.sep)||!targetFile.startsWith(stage+path.sep)||
            await fs.realpath(sourceFile)!==sourceFile)throw Error("Недопустимый путь в комплекте озвучки.");
        const stat=await fs.lstat(sourceFile);
        if(!stat.isFile()||stat.size!==file.bytes)throw Error("Файл комплекта озвучки повреждён.");
        await fs.mkdir(path.dirname(targetFile),{recursive:true});
        const hash=createHash("sha256");
        const verify=new Transform({transform(chunk,_encoding,done){hash.update(chunk);done(null,chunk);}});
        await pipeline(createReadStream(sourceFile),verify,createWriteStream(targetFile,{flags:"wx"}),{signal});
        if(hash.digest("hex")!==file.sha256)throw Error("Файл комплекта озвучки не прошёл проверку.");
        copied+=file.bytes;
      }));
      const failed=results.find(result=>result.status==="rejected");
      if(failed)throw failed.reason;
      onProgress({copied,total});
    }
    await fs.writeFile(path.join(stage,manifestName),raw,{flag:"wx"});
    signal?.throwIfAborted();
    await fs.rename(stage,target);
  }finally{
    // Only this attempt's resolved temporary directory may be discarded.
    if(path.dirname(stage)===parent&&path.basename(stage).startsWith("tts-install-")&&await fs.realpath(stage).catch(()=>null)===stage)
      await fs.rm(stage,{recursive:true,force:true});
  }
}

module.exports={installVoiceBundle};
