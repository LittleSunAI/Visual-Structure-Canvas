"use strict";

const fs=require("node:fs/promises");
const path=require("node:path");
const crypto=require("node:crypto");

const TEST_FILE=/\.(?:test|spec)\.(?:c|m)?(?:js|ts)$/iu;
const SCENARIO_FILE=/\.scenario\.(?:c|m)?js$/iu;
const EXCLUDED=new Set(["node_modules","tooling","fixtures","mocks","helpers","archive","artifacts",".git"]);
const sha=value=>crypto.createHash("sha256").update(value).digest("hex");
const slash=value=>String(value||"").replace(/\\/gu,"/");

function kindFor(relativePath){
  const first=slash(relativePath).split("/")[0].toLowerCase();
  return ["unit","integration","ui","smoke","real"].includes(first)?first:"unit";
}

function discoverNames(source,relativePath){
  const lines=String(source).split(/\r?\n/u),tests=[];
  const pattern=/\b(?:test|it)\s*\(\s*(["'`])([^\n]*?)\1/gu;
  for(let index=0;index<lines.length;index++){
    pattern.lastIndex=0;
    let match;
    while((match=pattern.exec(lines[index]))){
      const name=match[2].replace(/\\([\\"'`])/gu,"$1").trim();
      if(!name||name.includes("${"))continue;
      tests.push({name,line:index+1,column:match.index+1,testId:sha(`node-test:${slash(relativePath)}:${name}:${index+1}:${match.index+1}`).slice(0,24)});
    }
  }
  return tests;
}

async function scanCatalog(autotestsRoot){
  const root=path.resolve(autotestsRoot),files=[];
  async function walk(directory,relative=""){
    const entries=await fs.readdir(directory,{withFileTypes:true});
    for(const entry of entries){
      if(entry.isSymbolicLink())continue;
      const next=relative?path.join(relative,entry.name):entry.name,absolute=path.join(directory,entry.name);
      if(entry.isDirectory()){
        if(!EXCLUDED.has(entry.name))await walk(absolute,next);
        continue;
      }
      if(!entry.isFile()||(!TEST_FILE.test(entry.name)&&!SCENARIO_FILE.test(entry.name)))continue;
      const source=await fs.readFile(absolute,"utf8"),stat=await fs.stat(absolute),relativePath=slash(next),scenario=SCENARIO_FILE.test(entry.name),tests=scenario?[]:discoverNames(source,relativePath),runner=scenario?"node:scenario":"node:test";
      files.push({fileId:sha(`${runner}-file:${relativePath}`).slice(0,24),relativePath,kind:kindFor(relativePath),runner,size:stat.size,mtimeMs:stat.mtimeMs,hash:sha(source),tests:tests.length?tests:[{name:path.basename(relativePath).replace(/\.scenario\.(?:c|m)?js$/iu,""),line:1,column:1,testId:sha(`${runner}-test:${relativePath}`).slice(0,24)}]});
    }
  }
  await walk(root);
  files.sort((a,b)=>a.relativePath.localeCompare(b.relativePath));
  const tests=files.flatMap(file=>file.tests.map(test=>({...test,fileId:file.fileId,relativePath:file.relativePath,kind:file.kind,runner:file.runner})));
  return {schemaVersion:1,revision:Date.now(),root,generatedAt:new Date().toISOString(),files,tests,summary:{files:files.length,tests:tests.length,byKind:Object.fromEntries(["unit","integration","ui","smoke","real"].map(kind=>[kind,files.filter(file=>file.kind===kind).length]))}};
}

module.exports={scanCatalog,discoverNames,kindFor,TEST_FILE,SCENARIO_FILE};
