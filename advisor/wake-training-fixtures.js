"use strict";
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {inspectPcmWav}=require('../voice/wav'),{normalizeWakePhrase}=require('./wake-service');
async function prepareWakeFixtures(job,{assertCurrent=()=>{},root=path.join(__dirname,'../assets/advisor-wake-negatives')}={}){
 const file=path.join(root,'manifest.json'),stat=await fs.stat(file);if(stat.size>256*1024)throw Error('Служебный набор обращения слишком большой.');
 const manifest=JSON.parse(await fs.readFile(file,'utf8')),config=JSON.parse((await fs.readFile(path.join(job,'job.json'),'utf8')).replace(/^\uFEFF/,'')),language=/^[a-zA-Z 0-9]+$/u.test(config.phrase)?'en':'ru',rows=manifest.languages?.[language];
 if(manifest.schemaVersion!==1||!Array.isArray(rows)||rows.length<20||rows.length>500)throw Error('Служебный набор обращения отсутствует или повреждён.');
 const negatives=[],validationNegatives=[];
 for(const row of rows){assertCurrent();if(!new RegExp('^'+language+'/(negative|validation)-[0-9]+\\.wav$').test(row.file)||!['negative','validation'].includes(row.role)||typeof row.word!=='string'||!/^[a-f0-9]{64}$/u.test(row.sha256))throw Error('Неверный адрес служебного примера.');
  if(normalizeWakePhrase(row.word)===normalizeWakePhrase(config.phrase))continue;
  const input=path.join(root,...row.file.split('/')),info=await fs.lstat(input);if(info.isSymbolicLink()||info.size>100000)throw Error('Служебный пример перенаправлен или слишком большой.');const bytes=await fs.readFile(input);if(crypto.createHash('sha256').update(bytes).digest('hex')!==row.sha256)throw Error('Контрольная сумма служебного примера не совпала.');inspectPcmWav(bytes,{maxDurationSeconds:3});
  const name=path.basename(row.file);await fs.writeFile(path.join(job,name),bytes,{flag:'wx'});(row.role==='negative'?negatives:validationNegatives).push(name);
 }
 if(negatives.length<10||validationNegatives.length<5)throw Error('Недостаточно независимых служебных примеров.');assertCurrent();await fs.writeFile(path.join(job,'job.json'),JSON.stringify({...config,negatives,validationNegatives}),'utf8');return {language,negativeCount:negatives.length,validationCount:validationNegatives.length};
}
module.exports={prepareWakeFixtures};
