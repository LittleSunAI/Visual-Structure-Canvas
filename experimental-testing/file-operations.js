"use strict";
const fs=require("node:fs/promises"),path=require("node:path"),crypto=require("node:crypto");

function fail(code,message){throw Object.assign(new Error(message),{code});}
function safeRelative(root,relative){
  const value=String(relative||"").replace(/\\/g,"/"),parts=value.split("/");
  if(!value||value.startsWith("/")||/[:\x00]/.test(value)||parts.some(part=>!part||part==="."||part===".."))fail("TESTING_PATH_ESCAPE","Недопустимый путь файла варианта.");
  const target=path.resolve(root,...parts),back=path.relative(path.resolve(root),target);
  if(!back||back.startsWith("..")||path.isAbsolute(back))fail("TESTING_PATH_ESCAPE","Путь файла вышел из разрешённого каталога.");
  return target;
}
async function assertNoLinks(root,target){
  let current=path.resolve(root);
  for(const part of ["",...path.relative(current,target).split(path.sep)]){
    if(part)current=path.join(current,part);
    try{const stat=await fs.lstat(current);if(stat.isSymbolicLink())fail("TESTING_PATH_LINK","Запись через ссылку запрещена.");}catch(error){if(error.code!=="ENOENT")throw error;}
  }
}
async function hashFile(target){try{return `sha256:${crypto.createHash("sha256").update(await fs.readFile(target)).digest("hex")}`;}catch(error){if(error.code==="ENOENT")return null;throw error;}}
function objectPath(paths,hash){if(!/^sha256:[a-f0-9]{64}$/.test(String(hash)))fail("TESTING_OBJECT_CORRUPT","Некорректный хеш объекта варианта.");const digest=hash.slice(7);return path.join(paths.objects,digest.slice(0,2),digest);}
async function verifyObject(paths,hash){const source=objectPath(paths,hash);await assertNoLinks(paths.objects,source);if(await hashFile(source)!==hash)fail("TESTING_OBJECT_CORRUPT","Объект варианта отсутствует или повреждён.");return source;}
async function expectFile(root,relative,expected){const target=safeRelative(root,relative);await assertNoLinks(root,target);if(await hashFile(target)!==(expected||null))fail("TESTING_FILE_CONFLICT",`Файл изменён другим действием: ${relative}`);return target;}
async function replaceFile({paths,root,relative,expected,next,suffix="restore",signal=null}){
  if(signal?.aborted)fail("OPERATION_STOPPED","Операция остановлена.");
  const destination=await expectFile(root,relative,expected);
  if(!next){await fs.rm(destination,{force:true});return;}
  const source=await verifyObject(paths,next),temporary=`${destination}.${process.pid}.${crypto.randomUUID()}.${suffix}.tmp`;
  await fs.mkdir(path.dirname(destination),{recursive:true});
  try{await fs.copyFile(source,temporary);if(await hashFile(temporary)!==next)fail("TESTING_OBJECT_CORRUPT","Объект изменился во время чтения.");if(signal?.aborted)fail("OPERATION_STOPPED","Операция остановлена.");await expectFile(root,relative,expected);await fs.rename(temporary,destination);}finally{await fs.rm(temporary,{force:true}).catch(()=>{});}
}
module.exports={safeRelative,assertNoLinks,hashFile,verifyObject,expectFile,replaceFile};
