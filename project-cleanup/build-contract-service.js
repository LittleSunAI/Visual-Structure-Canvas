"use strict";

const fs=require("node:fs/promises");
const path=require("node:path");

class CleanupBuildContractService{
  async discover(sourceRoot){const root=path.resolve(sourceRoot),contract={schemaVersion:1,root,kind:"unknown",commands:[],sourceFiles:[],createdAt:new Date().toISOString()};
    const packagePath=path.join(root,"package.json");try{const pkg=JSON.parse(await fs.readFile(packagePath,"utf8"));contract.kind="node";contract.sourceFiles.push("package.json");for(const name of ["typecheck","lint","test","build"]){if(pkg.scripts?.[name])contract.commands.push({id:`npm-${name}`,label:`npm run ${name}`,argv:[process.platform==="win32"?"npm.cmd":"npm","run",name],cwd:".",kind:name,timeoutMs:name==="test"?300000:180000,required:name==="build"||name==="test"});}}catch(error){if(error.code!=="ENOENT")contract.errors=[{code:"PACKAGE_JSON_INVALID",message:error.message}];}
    if(contract.kind==="unknown"){for(const name of ["*.sln","*.csproj"]){void name;}const entries=await fs.readdir(root).catch(()=>[]);const solution=entries.find(name=>name.endsWith(".sln")),project=entries.find(name=>name.endsWith(".csproj"));if(solution||project){const file=solution||project;contract.kind="dotnet";contract.sourceFiles.push(file);contract.commands.push({id:"dotnet-build",label:"dotnet build",argv:["dotnet","build",file,"--nologo"],cwd:".",kind:"build",timeoutMs:300000,required:true},{id:"dotnet-test",label:"dotnet test",argv:["dotnet","test",file,"--nologo","--no-build"],cwd:".",kind:"test",timeoutMs:300000,required:false});}}
    if(contract.kind==="unknown"){try{await fs.access(path.join(root,"requirements.txt"));contract.kind="python";contract.sourceFiles.push("requirements.txt");contract.commands.push({id:"python-tests",label:"python -m unittest",argv:["python","-m","unittest","discover"],cwd:".",kind:"test",timeoutMs:300000,required:false});}catch(_) {}}
    return contract;
  }
}

module.exports={CleanupBuildContractService};
