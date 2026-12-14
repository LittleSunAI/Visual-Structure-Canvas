"use strict";
const fs=require("node:fs/promises"),path=require("node:path");
const {createSnapshotReader}=require("../implementation-map/snapshot-read-tools");
const {physicalPath}=require("../multi-project/model-source-permissions");
const {invariant}=require("../multi-project/errors");

// Reuse the existing bounded native snapshot tools. Windows deny-root remains
// intact; every host read needs this turn's live delegated grant, before and
// after I/O. No shell, arbitrary root, write tool or renderer callback.
function createContentScopedReader({root,validate,validateCall=null,signal}){
 invariant(path.isAbsolute(root||"")&&typeof validate==="function","CONTENT_READER_SCOPE_REQUIRED","A native turn must supply its root and current grant.");
 root=path.resolve(root);const expectedRoot=physicalPath(root);let reads=0;const pending=new Set();
 const handle=async(name,args)=>{
  await validate();
  const actual=await fs.realpath(root);invariant(physicalPath(actual)===expectedRoot,"CONTENT_READER_SCOPE_CHANGED","Native reader root changed.");
  const reader=createSnapshotReader(actual,signal),result=await reader.handleTool(name,args);
  await validate();invariant(physicalPath(await fs.realpath(root))===expectedRoot,"CONTENT_READER_SCOPE_CHANGED","Native reader root changed during I/O.");reads+=reader.sourceReadCount;return result;
 };
 return {root,...(validateCall?{validateCall}:{}),get sourceReadCount(){return reads;},get activeReadCount(){return pending.size;},async waitForIdle(){while(pending.size)await Promise.allSettled([...pending]);},handleTool(name,args){
  const call=handle(name,args).finally(()=>pending.delete(call));pending.add(call);return call;
 }};
}
module.exports={createContentScopedReader};
