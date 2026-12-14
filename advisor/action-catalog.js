"use strict";

const fs=require("fs/promises");
const path=require("path");
const crypto=require("crypto");

const ACTION_KINDS=new Set(["build","test","start","stop","restart","status","command"]);

function digest(value){return crypto.createHash("sha256").update(value).digest("hex");}
function inside(root,candidate){const relative=path.relative(path.resolve(root),path.resolve(candidate));return relative===""||(!relative.startsWith("..")&&!path.isAbsolute(relative));}
function invalid(message){return Object.assign(new Error(message),{code:"INVALID_ACTION_CATALOG"});}

function normalizeCatalog(raw,projectRoot,sourceText){
  if(!raw||raw.schemaVersion!==1||!Number.isInteger(raw.revision)||raw.revision<0)throw invalid("Action catalog requires schemaVersion 1 and a non-negative integer revision.");
  const source=Array.isArray(raw.actions)?raw.actions:Object.entries(raw.actions||{}).map(([id,value])=>({id,...value}));
  const ids=new Set(),actions=[];
  for(const value of source){
    const id=String(value?.id||"").trim();if(!/^[a-z0-9][a-z0-9._-]{0,79}$/i.test(id)||ids.has(id))throw invalid("Action IDs must be unique and stable.");ids.add(id);
    const kind=String(value.kind||"command");if(!ACTION_KINDS.has(kind))throw invalid(`Unsupported action kind: ${kind}`);
    const executable=String(value.executable||"").trim();if(!executable||/[\r\n\0]/.test(executable))throw invalid(`Action ${id} has an invalid executable.`);
    if(!Array.isArray(value.args)||value.args.some(item=>typeof item!=="string"||/[\0\r\n]/.test(item)))throw invalid(`Action ${id} args must be separate strings.`);
    const cwd=path.resolve(projectRoot,String(value.cwd||"."));if(!inside(projectRoot,cwd))throw invalid(`Action ${id} cwd escapes the project root.`);
    const timeoutMs=Math.min(24*60*60*1000,Math.max(1000,Number(value.timeoutMs)||10*60*1000));
    const supportedProfiles=Array.isArray(value.supportedProfiles)&&value.supportedProfiles.length?value.supportedProfiles.map(String):["attached_projects","full_computer"];
    if(supportedProfiles.some(item=>!["advice_read_only","attached_projects","full_computer"].includes(item)))throw invalid(`Action ${id} contains an unknown profile.`);
    actions.push({id,title:String(value.title||id),kind,executable,args:[...value.args],cwd,timeoutMs,processKey:value.processKey?String(value.processKey):null,readOnly:Boolean(value.readOnly),supportedProfiles,envAllowlist:Array.isArray(value.envAllowlist)?value.envAllowlist.map(String):[],logPolicy:{maxBytes:Math.min(1024*1024,Math.max(1024,Number(value.logPolicy?.maxBytes)||128*1024))}});
  }
  return {schemaVersion:1,revision:raw.revision,sourceDigest:digest(sourceText),actions};
}

async function readActionCatalog(projectRoot){
  const root=await fs.realpath(path.resolve(projectRoot)),filePath=path.join(root,".canvas","actions.json"),sourceText=await fs.readFile(filePath,"utf8");
  let raw;try{raw=JSON.parse(sourceText);}catch(error){throw invalid(`Action catalog is not valid JSON: ${error.message}`);}
  return {...normalizeCatalog(raw,root,sourceText),filePath,projectRoot:root};
}

module.exports={ACTION_KINDS,inside,normalizeCatalog,readActionCatalog};
