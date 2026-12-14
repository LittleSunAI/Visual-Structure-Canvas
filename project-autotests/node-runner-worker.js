"use strict";

const fs=require("node:fs");
const {run}=require("node:test");

const request=JSON.parse(fs.readFileSync(process.argv[2],"utf8"));
const clean=value=>{
  if(typeof value==="string")return value.slice(-16000);
  if(value==null||typeof value==="number"||typeof value==="boolean")return value;
  if(value instanceof Error)return {name:value.name,message:value.message,code:value.code||null,stack:String(value.stack||"").split(/\r?\n/u).slice(0,12).join("\n")};
  if(Array.isArray(value))return value.slice(0,100).map(clean);
  if(typeof value==="object"){const result={};for(const [key,item] of Object.entries(value)){if(["details","error","name","file","line","column","nesting","duration_ms","type","message","skip","todo"].includes(key))result[key]=clean(item);}return result;}
  return String(value);
};
const emit=(type,data)=>process.stdout.write(`VSC_AUTOTEST_EVENT ${JSON.stringify({type,data:clean(data)})}\n`);
async function main(){let failed=0;try{
  // Этот worker уже является отдельным процессом с очищенным окружением и запускает
  // ровно один файл. Дополнительная process-изоляция скрывает события отдельных
  // test(...) за единственным итогом файла, поэтому здесь намеренно используется none.
  // cwd и env уже заданы при spawn самого worker. При isolation="none" Node
  // запрещает передавать env повторно.
  const stream=run({files:request.files,isolation:"none",concurrency:false,forceExit:false});
  for await(const event of stream){emit(event.type,event.data);if(event.type==="test:fail")failed++;}
  emit("worker:complete",{failed});
  process.exitCode=failed?1:0;
}catch(error){emit("worker:error",error);process.exitCode=2;}}
main();
