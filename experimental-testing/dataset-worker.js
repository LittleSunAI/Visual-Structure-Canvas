"use strict";
const fs=require("node:fs"),path=require("node:path"),{parentPort,workerData}=require("node:worker_threads"),{DatabaseSync}=require("node:sqlite");
function fail(code,message){throw Object.assign(new Error(message),{code});}
function open(file){fs.mkdirSync(path.dirname(file),{recursive:true});const db=new DatabaseSync(path.toNamespacedPath(file));db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS observations (run_id TEXT NOT NULL, sample_key TEXT NOT NULL, ordinal INTEGER NOT NULL, label TEXT NOT NULL, value_json TEXT, unit TEXT, note TEXT, status TEXT NOT NULL, parameters_json TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(run_id,sample_key)); CREATE INDEX IF NOT EXISTS observations_run_ordinal ON observations(run_id,ordinal);");return db;}
function primitive(value){return value===null||["string","boolean"].includes(typeof value)||typeof value==="number"&&Number.isFinite(value);}
function normalize(item,ordinal,prior=null){
 if(!item||typeof item!=="object"||Array.isArray(item))fail("DATASET_INVALID_OBSERVATION","Наблюдение должно быть отдельной записью.");
 const sampleKey=String(item.sampleKey||"").trim();if(!sampleKey)fail("DATASET_SAMPLE_KEY_REQUIRED","Наблюдению нужен собственный ключ измерения.");
 for(const field of ["label","unit","note"])if(item[field]!=null&&typeof item[field]!=="string")fail("DATASET_INVALID_OBSERVATION",`Поле ${field} должно содержать текст.`);
 const value=item.value??null;if(!primitive(value))fail("DATASET_INVALID_VALUE",`Некорректное значение наблюдения ${sampleKey}.`);
 const note=item.note==null?null:String(item.note),hasValue=Object.prototype.hasOwnProperty.call(item,"value");let status=item.status||((hasValue||note?.trim())?"observed":"unknown");if(!["observed","failed","skipped","unknown"].includes(status))fail("DATASET_INVALID_STATUS",`Некорректный исход наблюдения ${sampleKey}.`);if(status==="observed"&&!hasValue&&!note?.trim())status="unknown";
 const parameters=item.parameters??[];if(!Array.isArray(parameters)||parameters.some(parameter=>!parameter||typeof parameter.name!=="string"||!primitive(parameter.value??null)))fail("DATASET_INVALID_PARAMETERS",`Некорректные условия наблюдения ${sampleKey}.`);
 return {sampleKey,ordinal,label:String(item.label||prior?.label||"Наблюдение"),valueJson:JSON.stringify(value),unit:item.unit==null?null:String(item.unit),note,status,parametersJson:JSON.stringify(parameters.map(parameter=>({name:parameter.name,value:parameter.value??null})))};
}
function stats(db,runId){
 const totals=db.prepare("SELECT COUNT(*) AS count, MIN(ordinal) AS firstOrdinal, MAX(ordinal) AS lastOrdinal, SUM(CASE WHEN status='observed' THEN 1 ELSE 0 END) AS factCount FROM observations WHERE run_id=?").get(runId);
 const statuses=db.prepare("SELECT status,COUNT(*) AS count FROM observations WHERE run_id=? GROUP BY status").all(runId),groupCount=db.prepare("SELECT COUNT(*) AS count FROM (SELECT label,unit,status,parameters_json FROM observations WHERE run_id=? GROUP BY label,unit,status,parameters_json)").get(runId);
 const groups=db.prepare("SELECT label,unit,status,parameters_json AS parametersJson,COUNT(*) AS count,SUM(CASE WHEN json_type(value_json) IN ('integer','real') THEN 1 ELSE 0 END) AS numericCount,MIN(CASE WHEN json_type(value_json) IN ('integer','real') THEN json_extract(value_json,'$') END) AS minimum,MAX(CASE WHEN json_type(value_json) IN ('integer','real') THEN json_extract(value_json,'$') END) AS maximum,AVG(CASE WHEN json_type(value_json) IN ('integer','real') THEN json_extract(value_json,'$') END) AS mean FROM observations WHERE run_id=? GROUP BY label,unit,status,parameters_json ORDER BY label,unit,status,parameters_json LIMIT 200").all(runId).map(({parametersJson,...group})=>({...group,parameters:JSON.parse(parametersJson)}));
 return {...totals,count:Number(totals.count),factCount:Number(totals.factCount||0),statusCounts:Object.fromEntries(statuses.map(item=>[item.status,Number(item.count)])),groups,groupCount:Number(groupCount.count),hasMoreGroups:Number(groupCount.count)>groups.length};
}
const rowFields="sample_key AS sampleKey, ordinal, label, value_json AS valueJson, unit, note, status, parameters_json AS parametersJson";
function publicRow(row){const {valueJson,parametersJson,...item}=row;return {...item,value:JSON.parse(valueJson),parameters:JSON.parse(parametersJson)};}
function append(db,data){
 const insert=db.prepare("INSERT INTO observations(run_id,sample_key,ordinal,label,value_json,unit,note,status,parameters_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)"),existing=db.prepare(`SELECT ${rowFields} FROM observations WHERE run_id=? AND sample_key=?`),rows=Array.isArray(data.observations)?data.observations:[];
 let nextOrdinal=Number(db.prepare("SELECT COALESCE(MAX(ordinal),-1) AS value FROM observations WHERE run_id=?").get(data.runId).value)+1,appended=0,duplicates=0;
 db.exec("BEGIN IMMEDIATE");
 try{for(const item of rows){const key=String(item?.sampleKey||"").trim(),prior=existing.get(data.runId,key),row=normalize(item,prior?Number(prior.ordinal):nextOrdinal,prior);
   if(prior){if(["label","valueJson","unit","note","status","parametersJson"].some(field=>row[field]!==prior[field]))fail("DATASET_SAMPLE_CONFLICT",`Наблюдение ${key} уже сохранено с другими данными. Исходное значение не изменено.`);duplicates++;continue;}
   insert.run(data.runId,row.sampleKey,row.ordinal,row.label,row.valueJson,row.unit,row.note,row.status,row.parametersJson,new Date().toISOString());nextOrdinal++;appended++;
  }db.exec("COMMIT");}catch(error){db.exec("ROLLBACK");throw error;}
 return {...stats(db,data.runId),appended,duplicates,file:data.file};
}
function exportRows(db,data){
 const root=path.resolve(data.exportRoot),pages=[];fs.mkdirSync(root,{recursive:true});db.exec("BEGIN");
 try{const summary=stats(db,data.runId);let chunk=[],offset=0;
  const save=()=>{if(!chunk.length)return;const file=path.join(root,`observations-${String(pages.length).padStart(4,"0")}.jsonl`),temporary=file+`.${process.pid}.tmp`;fs.writeFileSync(temporary,chunk.map(row=>JSON.stringify(row)).join("\n")+"\n");fs.renameSync(temporary,file);pages.push({path:file,offset,count:chunk.length});offset+=chunk.length;chunk=[];};
  for(const row of db.prepare(`SELECT ${rowFields} FROM observations WHERE run_id=? ORDER BY ordinal`).iterate(data.runId)){chunk.push(publicRow(row));if(chunk.length>=1000)save();}save();
  const summaryFile=path.join(root,"SUMMARY.json");fs.writeFileSync(summaryFile,JSON.stringify(summary,null,2)+"\n");db.exec("COMMIT");return {runId:data.runId,total:summary.count,pages,summaryFile,summary};
 }catch(error){db.exec("ROLLBACK");throw error;}
}
function execute(data){const db=open(data.file);try{
 if(data.operation==="append")return append(db,data);
 if(data.operation==="list")return db.prepare(`SELECT ${rowFields} FROM observations WHERE run_id=? ORDER BY ordinal LIMIT ? OFFSET ?`).all(data.runId,data.limit,data.offset).map(publicRow);
 if(data.operation==="stats")return stats(db,data.runId);
 if(data.operation==="export")return exportRows(db,data);
 fail("DATASET_OPERATION_UNKNOWN","Неизвестная операция хранилища измерений.");
}finally{db.close();}}
try{parentPort.postMessage({ok:true,result:execute(workerData)});}catch(error){parentPort.postMessage({ok:false,error:{code:error.code||"DATASET_WORKER_FAILED",message:error.message}});}
