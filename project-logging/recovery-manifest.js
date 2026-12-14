"use strict";
const fs=require('node:fs/promises'),path=require('node:path'),{LoggingFileAction}=require('./file-action');
// Read the last proven manifest version from existing file transactions. This
// supplies ownership evidence; it does not write code, enable collection or
// invent a registry entry from an event/name match.
async function recoveryManifest({projectId,projectRoot,storeRoot}){
  const directories=await fs.readdir(path.join(storeRoot,'operations'),{withFileTypes:true}).catch(cause=>{if(cause.code==='ENOENT')return [];throw cause;}),issues=[],versions=[];
  for(const row of directories.filter(row=>row.isDirectory()&&/^[a-f0-9-]{36}$/i.test(row.name)))for(const name of ['apply','remove','legacy-return','rebind']){
    try{const action=new LoggingFileAction({projectRoot,storeRoot,operationRoot:path.join(storeRoot,'operations',row.name),name}),record=await action.load();if(!record||!['COMMITTED','ROLLED_BACK'].includes(record.phase))continue;const stamp=record.restoredAt||record.committedAt,entry=record.entries.find(entry=>entry.relative==='manifest.json'&&entry.area==='store');if(!entry||!stamp)continue;
      const text=await action.version(entry,record.phase==='ROLLED_BACK'?'before':'after'),manifest=text===null?{schemaVersion:1,projectId:String(projectId),points:[],sets:[],runtime:null}:JSON.parse(text);
      if(manifest.schemaVersion!==1||manifest.projectId!==String(projectId)||!Array.isArray(manifest.points)||!Array.isArray(manifest.sets))throw Error('Сохранённая версия не принадлежит этому реестру.');
      versions.push({manifest,stamp,operationId:row.name,name,phase:record.phase});
    }catch(cause){issues.push({kind:'recovery-evidence',message:`${row.name}/${name}: ${cause.message}`});}
  }
  let latest=null;
  for(const version of versions.sort((a,b)=>a.stamp.localeCompare(b.stamp))){
    // A selected rebind recovers only chosen rows; absence there is not removal.
    // Apply/remove snapshots remain authoritative, including an empty removal.
    if(latest&&version.name==='rebind'&&version.phase==='COMMITTED'){
      const points=new Map(latest.manifest.points.map(p=>[p.pointId,p]));
      for(const p of version.manifest.points)points.set(p.pointId,p);
      const sets=new Map(latest.manifest.sets.map(s=>[s.setId,s]));
      for(const s of version.manifest.sets){const old=sets.get(s.setId);sets.set(s.setId,{...s,pointIds:[...new Set([...(old?.pointIds||[]),...(s.pointIds||[])])]});}
      version.manifest={...version.manifest,points:[...points.values()],sets:[...sets.values()],runtime:version.manifest.runtime||latest.manifest.runtime};
    }
    latest=version;
  }
  return {manifest:latest?.manifest||null,proof:latest?{operationId:latest.operationId,savedAt:latest.stamp}:null,issues};
}
module.exports={recoveryManifest};
