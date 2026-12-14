"use strict";
const fs=require("node:fs"),path=require("node:path"),readline=require("node:readline");
const {safeRelative,assertNoLinks}=require("./file-operations");
async function appendMeasurementFile({store,datasetStore,projectId,taskId,runId,relativeFile,signal}){
 const root=path.join(store.paths(projectId).lab,String(taskId),String(runId)),file=safeRelative(root,relativeFile);await assertNoLinks(root,file);
 const input=fs.createReadStream(file,{encoding:"utf8"}),lines=readline.createInterface({input,crlfDelay:Infinity});let chunk=[],count=0,result=null;
 const stopped=()=>{if(signal?.aborted)throw Object.assign(new Error("Чтение измерений остановлено."),{code:"OPERATION_STOPPED"});};
 try{for await(const line of lines){stopped();if(!line.trim())continue;if(line.length>1024*1024)throw Object.assign(new Error("Слишком большая отдельная строка измерения."),{code:"DATASET_INVALID_OBSERVATION"});let row;try{row=JSON.parse(line);}catch(_){throw Object.assign(new Error(`Не удалось прочитать строку измерения ${count+1}.`),{code:"DATASET_INVALID_OBSERVATION"});}chunk.push(row);count++;if(chunk.length>=1000){result=await datasetStore.append(projectId,taskId,runId,chunk);chunk=[];}}stopped();if(chunk.length)result=await datasetStore.append(projectId,taskId,runId,chunk);return result||datasetStore.stats(projectId,taskId,runId);}finally{lines.close();input.destroy();}
}
module.exports={appendMeasurementFile};
