"use strict";

const fs = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const {AtomicRevisionStore} = require("./atomic-revision-store");

function inside(root, candidate) { const relative=path.relative(path.resolve(root),path.resolve(candidate));return relative===""||(!relative.startsWith("..")&&!path.isAbsolute(relative)); }

class AttachedScopeStore {
  constructor({filePath, protectedRoots = [], clock = Date.now} = {}) {
    this.protectedRoots=protectedRoots.map(value=>path.resolve(value));this.clock=clock;
    this.store=new AtomicRevisionStore({filePath,clock,initialValue:()=>({schemaVersion:1,revision:0,updatedAt:new Date(0).toISOString(),grants:[]}),validate:value=>Array.isArray(value.grants)});
  }
  async initialize(){return this.store.load();}
  async list(){return this.store.get();}
  async attach(candidate,{expectedRevision=null,projectId=null,origin="folder-picker"}={}){
    const absolute=path.resolve(String(candidate||""));const stat=await fs.stat(absolute);if(!stat.isDirectory())throw Object.assign(new Error("Attached scope must be a directory."),{code:"INVALID_SCOPE"});
    const canonicalRoot=await fs.realpath(absolute);if(this.protectedRoots.some(root=>inside(root,canonicalRoot)||inside(canonicalRoot,root)))throw Object.assign(new Error("Protected Canvas storage cannot be attached as a project root."),{code:"PROTECTED_SCOPE"});
    return this.store.update(expectedRevision,current=>{const key=process.platform==="win32"?canonicalRoot.toLowerCase():canonicalRoot,existing=current.grants.find(item=>(process.platform==="win32"?item.canonicalRoot.toLowerCase():item.canonicalRoot)===key);if(existing){existing.status="available";existing.projectId=projectId||existing.projectId;return current;}current.grants.push({grantId:crypto.randomUUID(),projectId:projectId?String(projectId):null,canonicalRoot,origin:String(origin),grantedAt:new Date(this.clock()).toISOString(),status:"available"});return current;});
  }
  async detach(grantId,expectedRevision=null){return this.store.update(expectedRevision,current=>{const before=current.grants.length;current.grants=current.grants.filter(item=>item.grantId!==String(grantId||""));if(before===current.grants.length)throw Object.assign(new Error("Attached scope was not found."),{code:"SCOPE_NOT_FOUND"});return current;});}
  allows(candidate){const value=this.store.value;if(!value)return false;return value.grants.some(item=>item.status==="available"&&inside(item.canonicalRoot,candidate));}
}

module.exports={AttachedScopeStore,inside};
