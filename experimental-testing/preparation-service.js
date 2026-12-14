"use strict";

const fs=require("node:fs/promises");
const nativeFs=require("node:fs");
const path=require("node:path");
const crypto=require("node:crypto");
const {pipeline}=require("node:stream/promises");

function inside(root,candidate){const relative=path.relative(path.resolve(root),path.resolve(candidate));return relative===""||(!relative.startsWith("..")&&!path.isAbsolute(relative));}
function sha256(buffer){return crypto.createHash("sha256").update(buffer).digest("hex");}
async function sha256File(file,signal){const hash=crypto.createHash("sha256");await pipeline(nativeFs.createReadStream(file),hash,{signal});return hash.digest("hex");}
function aborted(signal){if(signal?.aborted){const error=new Error("Подготовка рабочей копии остановлена.");error.code="OPERATION_STOPPED";throw error;}}

class PreparationService{
  constructor({store,ignoredRootsProvider=()=>[]}={}){this.store=store;this.ignoredRootsProvider=ignoredRootsProvider;}
  async prepare({projectId,sourceRoot,signal,onProgress=()=>{}}){
    const paths=await this.store.ensureLayout(projectId),source=path.resolve(sourceRoot);
    if(inside(source,paths.root)||inside(paths.root,source)){const error=new Error("Рабочая копия должна находиться вне исходного проекта.");error.code="TESTING_ROOT_OVERLAP";throw error;}
    const staging=path.join(paths.root,`.worktree.${crypto.randomUUID()}.staging`),baselineStaging=path.join(paths.root,`.baseline.${crypto.randomUUID()}.staging`);
    await fs.mkdir(staging,{recursive:true});await fs.mkdir(baselineStaging,{recursive:true});
    const ignoredRoots=(await this.ignoredRootsProvider({projectId,sourceRoot:source})||[]).map(value=>path.resolve(value)).filter(value=>inside(source,value)&&value!==source),manifest={schemaVersion:1,projectId:String(projectId),sourceRoot:source,createdAt:new Date().toISOString(),entries:[],excluded:[]};
    let files=0,bytes=0;
    const walk=async(sourceDir,targetDir,relativeDir="")=>{
      aborted(signal);await fs.mkdir(targetDir,{recursive:true});
      for(const entry of await fs.readdir(sourceDir,{withFileTypes:true})){
        aborted(signal);const relative=path.join(relativeDir,entry.name),from=path.join(sourceDir,entry.name),to=path.join(targetDir,entry.name);if(ignoredRoots.some(root=>inside(root,from))){manifest.excluded.push({path:relative.replace(/\\/g,"/"),reason:"canvas-data"});continue;}const stat=await fs.lstat(from);
        if(stat.isSymbolicLink()){manifest.excluded.push({path:relative.replace(/\\/g,"/"),reason:"symbolic-link"});continue;}
        if(stat.isDirectory()){await walk(from,to,relative);continue;}
        if(!stat.isFile()){manifest.excluded.push({path:relative.replace(/\\/g,"/"),reason:"unsupported-type"});continue;}
        await fs.mkdir(path.dirname(to),{recursive:true});await fs.copyFile(from,to,nativeFs.constants.COPYFILE_EXCL);const hash=await sha256File(to,signal),objectDir=path.join(paths.objects,hash.slice(0,2)),objectPath=path.join(objectDir,hash);await fs.mkdir(objectDir,{recursive:true});
        try{await fs.copyFile(to,objectPath,nativeFs.constants.COPYFILE_EXCL);}catch(error){if(error.code!=="EEXIST")throw error;}
        files+=1;bytes+=stat.size;manifest.entries.push({path:relative.replace(/\\/g,"/"),size:stat.size,hash:`sha256:${hash}`});onProgress({files,bytes,path:relative});
      }
    };
    try{
      await walk(source,staging);
      for(const entry of manifest.entries){aborted(signal);const current=await sha256File(path.join(source,...entry.path.split("/")),signal);if(`sha256:${current}`!==entry.hash){const error=new Error(`Исходный проект изменился во время копирования: ${entry.path}`);error.code="SOURCE_CHANGED_DURING_PREPARATION";throw error;}}
      aborted(signal);await fs.writeFile(path.join(baselineStaging,"manifest.json"),`${JSON.stringify(manifest,null,2)}\n`,"utf8");
      await fs.rm(paths.worktree,{recursive:true,force:true});await fs.rm(paths.baseline,{recursive:true,force:true});
      await fs.rename(staging,paths.worktree);await fs.rename(baselineStaging,paths.baseline);
      return {paths,manifest,files,bytes,baselineId:`baseline-${sha256(Buffer.from(JSON.stringify(manifest.entries))).slice(0,16)}`};
    }catch(error){await fs.rm(staging,{recursive:true,force:true}).catch(()=>{});await fs.rm(baselineStaging,{recursive:true,force:true}).catch(()=>{});throw error;}
  }
}

module.exports={PreparationService,inside};
