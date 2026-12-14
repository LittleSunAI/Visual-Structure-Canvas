"use strict";

const fs=require("node:fs/promises"),path=require("node:path"),crypto=require("node:crypto");

function digest(text){return crypto.createHash("sha256").update(text,"utf8").digest("hex");}
function invalid(message,code="INVALID_ADVISOR_INTENT"){return Object.assign(new Error(message),{code});}

class AdvisorIntentStore{
  constructor({root}){this.root=path.resolve(root);this.queues=new Map();}
  filePath(projectId,workItemId){
    if(!/^[a-z0-9][a-z0-9-]{0,80}$/iu.test(String(projectId||""))||!String(workItemId||"").trim())throw invalid("A project work item is required.");
    return path.join(this.root,String(projectId),digest(String(workItemId)),"INTENT.md");
  }
  async read(projectId,workItemId){
    const filePath=this.filePath(projectId,workItemId);let text=null;
    try{text=await fs.readFile(filePath,"utf8");}catch(error){if(error.code!=="ENOENT")throw error;}
    return {exists:text!==null,text,revision:text===null?null:digest(text),filePath};
  }
  async write({projectId,workItemId,text,expectedRevision=null},{assertCurrent=null}={}){
    const filePath=this.filePath(projectId,workItemId),body=String(text||"");
    if(body.length>30000||!/^# .+/mu.test(body)||!["Что хотим получить","Как должно работать","Границы и договорённости","Что ещё нужно решить"].every(section=>body.includes(`## ${section}`)))throw invalid("INTENT.md needs a short title and the four agreed sections.");
    const operation=(this.queues.get(filePath)||Promise.resolve()).catch(()=>{}).then(async()=>{
      const current=await this.read(projectId,workItemId);
      if(current.revision!==expectedRevision)throw invalid("INTENT.md changed; reread before updating.","STALE_ADVISOR_INTENT");
      assertCurrent?.();if(current.text===body)return current;
      await fs.mkdir(path.dirname(filePath),{recursive:true});
      const temporary=`${filePath}.${process.pid}.${crypto.randomBytes(5).toString("hex")}.tmp`;
      try{const handle=await fs.open(temporary,"wx");try{await handle.writeFile(body,"utf8");await handle.sync();}finally{await handle.close();}assertCurrent?.();await fs.rename(temporary,filePath);}finally{await fs.rm(temporary,{force:true}).catch(()=>{});}
      return this.read(projectId,workItemId);
    });
    this.queues.set(filePath,operation);try{return await operation;}finally{if(this.queues.get(filePath)===operation)this.queues.delete(filePath);}
  }
}

module.exports={AdvisorIntentStore,digest};
