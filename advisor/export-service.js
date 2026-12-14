"use strict";

const fs=require("fs"),fsp=require("fs/promises"),path=require("path"),crypto=require("crypto"),yazl=require("yazl");
function hash(buffer){return crypto.createHash("sha256").update(buffer).digest("hex");}
function markdown(events){return ["# История глобального Ассистента Canvas","",...events.flatMap(event=>[`## ${event.kind} · ${event.finalizedAt||event.createdAt||""}`,"",String(event.text||`[${event.status}]`),""])].join("\n");}
async function exportAdvisorTimeline({filePath,events,threadId,generation}){
  const jsonl=Buffer.from(events.map(event=>JSON.stringify(event)).join("\n")+(events.length?"\n":""),"utf8"),md=Buffer.from(markdown(events),"utf8"),manifest=Buffer.from(JSON.stringify({schemaVersion:1,exportedAt:new Date().toISOString(),threadId:threadId||null,timelineGeneration:generation,eventCount:events.length,files:["timeline.jsonl","timeline.md"]},null,2)+"\n"),checksums=Buffer.from(JSON.stringify({"manifest.json":hash(manifest),"timeline.jsonl":hash(jsonl),"timeline.md":hash(md)},null,2)+"\n"),target=path.resolve(filePath),temporary=`${target}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  await fsp.mkdir(path.dirname(target),{recursive:true});
  await new Promise((resolve,reject)=>{const zip=new yazl.ZipFile(),output=fs.createWriteStream(temporary,{flags:"wx"});output.once("close",resolve);output.once("error",reject);zip.outputStream.once("error",reject);zip.outputStream.pipe(output);zip.addBuffer(manifest,"manifest.json");zip.addBuffer(jsonl,"timeline.jsonl");zip.addBuffer(md,"timeline.md");zip.addBuffer(checksums,"checksums.json");zip.end();});
  try{await fsp.rename(temporary,target);}catch(error){await fsp.rm(temporary,{force:true}).catch(()=>{});throw error;}return {filePath:target,eventCount:events.length,checksums:JSON.parse(checksums.toString("utf8"))};
}
module.exports={exportAdvisorTimeline,markdown,hash};
