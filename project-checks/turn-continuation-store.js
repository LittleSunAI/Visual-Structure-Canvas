"use strict";

const path=require("node:path");
const crypto=require("node:crypto");
const fs=require("node:fs/promises");
const {AtomicJsonStore}=require("../multi-project/atomic-json-store");

class ProjectCheckTurnContinuationStore{
  constructor({store}={}){if(!store)throw new Error("ProjectCheckTurnContinuationStore requires a project-check store.");this.store=store;this.inFlight=new Map();}
  file(projectRoot,sessionId,{role,assignmentId,operationId}){
    const digest=crypto.createHash("sha256").update(JSON.stringify([String(role||""),String(assignmentId||""),String(operationId||"")])).digest("hex");
    return path.join(this.store.paths(projectRoot,sessionId).contextDelivery,"active-turns",`${digest}.json`);
  }
  async read(projectRoot,sessionId,identity){return new AtomicJsonStore({filePath:this.file(projectRoot,sessionId,identity)}).read(null);}
  runOnce(projectRoot,sessionId,identity,operation){
    const key=this.file(projectRoot,sessionId,identity),existing=this.inFlight.get(key);if(existing)return existing;
    const pending=Promise.resolve().then(operation).finally(()=>{if(this.inFlight.get(key)===pending)this.inFlight.delete(key);});this.inFlight.set(key,pending);return pending;
  }
  async write(projectRoot,sessionId,identity,value){await new AtomicJsonStore({filePath:this.file(projectRoot,sessionId,identity)}).write({schemaVersion:1,...identity,...value});return value;}
  async list(projectRoot,sessionId){
    const directory=path.join(this.store.paths(projectRoot,sessionId).contextDelivery,"active-turns");
    const files=await fs.readdir(directory,{withFileTypes:true}).catch(error=>error?.code==="ENOENT"?[]:Promise.reject(error));
    const records=[];
    for(const file of files){if(!file.isFile()||!/^\w+\.json$/u.test(file.name))continue;records.push(await new AtomicJsonStore({filePath:path.join(directory,file.name)}).read(null));}
    return records.filter(Boolean);
  }
}

module.exports={ProjectCheckTurnContinuationStore};
