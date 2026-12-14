"use strict";
const fs=require("node:fs/promises");
const path=require("node:path");
const crypto=require("node:crypto");
const {inside}=require("./path-boundary");
const reject=message=>Object.assign(new Error(message),{code:"AUTOTEST_WRITE_REJECTED"});
const hash=buffer=>crypto.createHash("sha256").update(buffer).digest("hex");
const stopped=signal=>{if(signal?.aborted)throw Object.assign(new Error("Действие отменено; поздний ответ не применён."),{code:"AUTOTEST_CANCELED"});};
function relativePath(value){
  if(typeof value!=="string")throw reject("Путь должен быть строкой.");
  const relative=value.replace(/\\/gu,"/").replace(/^autotests\//u,"");
  if(!relative||relative.includes("\0")||relative.includes(":")||path.isAbsolute(relative)||relative.split("/").some(part=>!part||part==="."||part===".."||/[. ]$/u.test(part)||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part)))throw reject(`Недопустимый путь теста: ${value}`);
  return relative;
}
async function boundary(codeRoot,autotestsRoot,target=autotestsRoot){
  const realCode=await fs.realpath(codeRoot),realRoot=await fs.realpath(autotestsRoot);
  if(!inside(realCode,realRoot)||!inside(autotestsRoot,target))throw reject("Каталог autotests вышел за корень проекта.");
  let ancestor=target;
  while(true){
    try{const stat=await fs.lstat(ancestor);const real=await fs.realpath(ancestor);if(stat.isSymbolicLink()||!inside(realRoot,real))throw reject(`Путь проходит через ссылку за разрешённой границей: ${target}`);return;}
    catch(cause){if(cause.code!=="ENOENT")throw cause;const parent=path.dirname(ancestor);if(parent===ancestor)throw reject(`Нет разрешённого предка: ${target}`);ancestor=parent;}
  }
}
async function snapshot(codeRoot,autotestsRoot){
  await boundary(codeRoot,autotestsRoot);const files=new Map();
  async function walk(directory){for(const entry of await fs.readdir(directory,{withFileTypes:true})){
    if(entry.isSymbolicLink())continue;const target=path.join(directory,entry.name);
    if(entry.isDirectory()){if(!["node_modules","artifacts","archive",".git"].includes(entry.name))await walk(target);}else if(entry.isFile())files.set(path.relative(autotestsRoot,target).replace(/\\/gu,"/").toLowerCase(),hash(await fs.readFile(target)));
  }}await walk(autotestsRoot);return files;
}
async function current(target){try{return await fs.readFile(target);}catch(cause){if(cause.code==="ENOENT")return null;throw cause;}}
async function applyChanges({codeRoot,autotestsRoot,changes,baseline,signal,onChange=()=>{}}){
  stopped(signal);const items=[],seen=new Map();
  // Validate the whole batch before writing any user-visible file.
  for(const value of changes){
    const relative=relativePath(value?.path);if(typeof value.content!=="string"||!/[.](?:c|m)?(?:js|ts|json)$/iu.test(relative))throw reject(`Не передано содержимое или неподдерживаемый файл: ${relative}`);
    const key=relative.toLowerCase();if(seen.has(key)){if(seen.get(key)!==value.content)throw reject(`Несовместимые изменения одного пути: ${relative}`);continue;}seen.set(key,value.content);
    const target=path.resolve(autotestsRoot,relative);await boundary(codeRoot,autotestsRoot,target);
    const before=await current(target),expected=baseline.get(key)??null;
    if((before===null?null:hash(before))!==expected)throw reject(`Файл изменён после начала поручения: ${relative}`);
    items.push({relative,target,before,after:Buffer.from(value.content),temporary:null});
  }
  const committed=[];
  try{
    for(const item of items){stopped(signal);await boundary(codeRoot,autotestsRoot,item.target);await fs.mkdir(path.dirname(item.target),{recursive:true});await boundary(codeRoot,autotestsRoot,item.target);item.temporary=path.join(path.dirname(item.target),`.canvas-autotest-${crypto.randomUUID()}.tmp`);await fs.writeFile(item.temporary,item.after,{flag:"wx"});}
    for(const item of items){stopped(signal);await boundary(codeRoot,autotestsRoot,item.target);const value=await current(item.target);if((value===null?null:hash(value))!==(item.before===null?null:hash(item.before)))throw reject(`Файл изменён во время сохранения: ${item.relative}`);await fs.rename(item.temporary,item.target);item.temporary=null;committed.push(item);await onChange(item.relative);}
    return committed.map(item=>item.relative);
  }catch(cause){
    const rollbackErrors=[];
    for(const item of committed.reverse())try{
      await boundary(codeRoot,autotestsRoot,item.target);const value=await current(item.target);
      if(value===null||hash(value)!==hash(item.after)){rollbackErrors.push(`${item.relative}: новая пользовательская правка сохранена`);continue;}
      if(item.before===null)await fs.unlink(item.target);else await fs.writeFile(item.target,item.before);
    }catch(restoreError){rollbackErrors.push(`${item.relative}: ${restoreError.message}`);}
    cause.rollbackErrors=rollbackErrors;throw cause;
  }finally{for(const item of items)if(item.temporary)await fs.unlink(item.temporary).catch(()=>{});}
}
module.exports={relativePath,boundary,snapshot,applyChanges};
