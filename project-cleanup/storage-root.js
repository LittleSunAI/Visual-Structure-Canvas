"use strict";

const fs=require("node:fs");
const path=require("node:path");

function canonical(value){
  const resolved=path.resolve(String(value||""));
  try{return fs.realpathSync.native(resolved);}catch(_){return resolved;}
}

function inside(root,candidate){
  const relative=path.relative(canonical(root),canonical(candidate));
  return relative===""||(!relative.startsWith("..")&&!path.isAbsolute(relative));
}

function resolveProjectCleanupStorage(runtime){
  if(!runtime?.projectId||!runtime?.sourceRoot||!runtime?.canvasStoreRoot)throw Object.assign(new Error("Контекст проекта для очистки неполон."),{code:"CLEANUP_PROJECT_CONTEXT_INVALID"});
  const projectRoot=canonical(runtime.sourceRoot),targetRoot=canonical(runtime.workingRoot||runtime.sourceRoot),storeRoot=canonical(path.join(canonical(runtime.canvasStoreRoot),"project-cleanup"));
  if(inside(targetRoot,storeRoot)||inside(storeRoot,targetRoot))throw Object.assign(new Error("Каталог данных очистки пересекается с очищаемой областью проекта."),{code:"CLEANUP_STORAGE_OVERLAP",projectRoot,targetRoot,storeRoot});
  return Object.freeze({projectId:String(runtime.projectId),projectRoot,targetRoot,storeRoot});
}

module.exports={canonical,inside,resolveProjectCleanupStorage};
