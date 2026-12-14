"use strict";
const fs=require('node:fs/promises'),crypto=require('node:crypto');
function parseLines(bytes,{offset=0}={}){
 const records=[];let start=0;
 while(start<bytes.length){
  const newline=bytes.indexOf(10,start),end=newline<0?bytes.length:newline,row=bytes.subarray(start,end).toString('utf8').replace(/\r$/u,'');
  if(row.trim())try{
   const value=JSON.parse(row);if(!value||typeof value!=='object'||Array.isArray(value))throw Error('JSONL record must be an object');records.push(value);
  }catch(error){
   const rest=bytes.subarray(newline<0?bytes.length:newline+1).toString('utf8');
   const repairable=!rest.trim();
   return {records,corruption:{code:'CLEANUP_STREAM_CORRUPT',offset:offset+start,repairable,message:repairable?'Последняя запись журнала повреждена; исправные записи сохранены.':'Журнал повреждён внутри; автоматическое обрезание запрещено.'}};
  }
  start=newline<0?bytes.length:newline+1;
 }
 return {records,corruption:null};
}
function corruptError(corruption){return Object.assign(new Error(corruption.message),corruption);}
async function repairTail(target){
 const bytes=await fs.readFile(target),parsed=parseLines(bytes);
 if(!parsed.corruption)return parsed;
 if(!parsed.corruption.repairable)throw corruptError(parsed.corruption);
 const backup=target+'.corrupt-'+crypto.randomUUID()+'.bak',saved=await fs.open(backup,'wx',0o600);
 try{await saved.writeFile(bytes);await saved.sync();}finally{await saved.close();}
 const handle=await fs.open(target,'r+');
 try{
  const actual=await handle.readFile();if(!actual.equals(bytes))throw Object.assign(new Error('Журнал изменился во время восстановления; сохранён резерв, исходный журнал не обрезан.'),{code:'CLEANUP_STREAM_CHANGED',backup});
  await handle.truncate(parsed.corruption.offset);await handle.sync();
 }finally{await handle.close();}
 return {...parsed,backup};
}
module.exports={parseLines,corruptError,repairTail};
