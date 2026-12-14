"use strict";
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');
function buildCleanupFileHelper(root=path.resolve(__dirname,'..')){
 if(process.platform!=='win32')throw new Error('Cleanup helper must be built on Windows.');
 const directory=path.join(root,'tools'),source=path.join(directory,'cleanup-safe-file.cs'),binary=path.join(directory,'cleanup-safe-file.exe'),compiler=path.join(process.env.SystemRoot||'C:\\Windows','Microsoft.NET','Framework64','v4.0.30319','csc.exe');
 const result=spawnSync(compiler,['/nologo','/out:'+binary,source],{cwd:root,windowsHide:true,encoding:'utf8'});
 if(result.error||result.status!==0)throw new Error('Cleanup helper compilation failed: '+(result.error?.message||result.stderr||result.stdout));
 const digest=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
 const provenance={sourceHash:digest(source),binaryHash:digest(binary),compiler,compiledAt:new Date().toISOString()};
 fs.writeFileSync(path.join(directory,'cleanup-safe-file.provenance.json'),JSON.stringify(provenance,null,2));return provenance;
}
if(require.main===module)process.stdout.write(JSON.stringify(buildCleanupFileHelper())+'\n');
module.exports={buildCleanupFileHelper};
