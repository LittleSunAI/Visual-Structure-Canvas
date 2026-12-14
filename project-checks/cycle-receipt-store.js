"use strict";
const path=require("node:path"),fs=require("node:fs/promises"),crypto=require("node:crypto"),{AtomicJsonStore}=require("../multi-project/atomic-json-store");

// Native dispatch receipts, not another copy of the session's phase/documents.
class CheckCycleReceiptStore{
 constructor({store}){this.store=store;this.tails=new Map();}
 directory(root,sessionId){return path.join(this.store.paths(root,sessionId).root,"execution-cycles",sessionId);}
 legacyDirectory(root,sessionId){return path.join(this.store.paths(root,sessionId).contextDelivery,"execution-cycles");}
 file(root,sessionId,operationId){return path.join(this.directory(root,sessionId),`${crypto.createHash("sha256").update(String(operationId)).digest("hex")}.json`);}
 async read(root,sessionId,operationId){const file=this.file(root,sessionId,operationId),saved=await new AtomicJsonStore({filePath:file}).read(null);return saved||new AtomicJsonStore({filePath:path.join(this.legacyDirectory(root,sessionId),path.basename(file))}).read(null);}
 update(root,sessionId,operationId,update){
  const file=this.file(root,sessionId,operationId),previous=this.tails.get(file)||Promise.resolve();
  const pending=previous.catch(()=>{}).then(async()=>{const store=new AtomicJsonStore({filePath:file}),saved=await store.read(null),current=saved||await this.read(root,sessionId,operationId),next=await update(current);if(!saved||JSON.stringify(next)!==JSON.stringify(current))await store.write(next);return next;}).finally(()=>{if(this.tails.get(file)===pending)this.tails.delete(file);});this.tails.set(file,pending);return pending;
 }
 recordExecutionContext(root,receipt){
  const file=path.join(this.store.paths(root).root,'execution-context.json'),previous=this.tails.get(file)||Promise.resolve();const work=previous.catch(()=>{}).then(async()=>{
   const {invariant}=require('../multi-project/errors'),{physicalPath}=require('../multi-project/model-source-permissions'),saved=await this.store.readCycleReceiptReadonly(root,receipt.sessionId,receipt.operationId,{projectId:receipt.projectId});
   invariant(saved?.state==='started'&&saved.commandId===receipt.commandId&&saved.kind!=='source-control'&&physicalPath(saved.sourceRoot)===physicalPath(root),'NATIVE_CHECK_NOT_STARTED','Only an admitted native check callback can select execution context.');const reference={sessionId:saved.sessionId,operationId:saved.operationId,commandId:saved.commandId,sourceRoot:physicalPath(root),storeRoot:physicalPath(this.store.paths(root).root)},known=await this.store.executionContextReadonly(root,{projectId:receipt.projectId});if(known&&JSON.stringify(known.reference)===JSON.stringify(reference))return known;
   invariant(!known||known.revision<Number.MAX_SAFE_INTEGER,'TARGET_MISMATCH','Check execution revision exhausted.');const next={schemaVersion:1,projectId:receipt.projectId,revision:(known?.revision||0)+1,reference};await new AtomicJsonStore({filePath:file}).write(next);return next;
  }).finally(()=>{if(this.tails.get(file)===work)this.tails.delete(file);});this.tails.set(file,work);return work;
 }
 async list(root,sessionId){
  const receipts=new Map();
  for(const directory of [this.legacyDirectory(root,sessionId),this.directory(root,sessionId)]){
   const entries=await fs.readdir(directory,{withFileTypes:true}).catch(error=>error.code==="ENOENT"?[]:Promise.reject(error));
   for(const entry of entries)if(entry.isFile()&&/^[0-9a-f]{64}\.json$/u.test(entry.name)){const value=await new AtomicJsonStore({filePath:path.join(directory,entry.name)}).read(null);if(value)receipts.set(value.operationId,value);}
  }
  return [...receipts.values()].sort((a,b)=>String(a.acceptedAt).localeCompare(String(b.acceptedAt)));
 }
 async sessionIds(root){
  const paths=this.store.paths(root),ids=new Set();
  for(const directory of [paths.sessions,path.join(paths.root,"execution-cycles")]){
   const entries=await fs.readdir(directory,{withFileTypes:true}).catch(error=>error.code==="ENOENT"?[]:Promise.reject(error));
   for(const entry of entries)if(entry.isDirectory()&&/^check-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(entry.name))ids.add(entry.name);
  }
  return [...ids].sort();
 }
}
module.exports={CheckCycleReceiptStore};
