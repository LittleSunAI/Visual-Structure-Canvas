"use strict";
const fs=require("fs/promises");
const path=require("path");
async function nearestExistingDirectory(directory){let probe=path.resolve(directory);for(;;){try{const stat=await fs.lstat(probe);return stat.isDirectory()?probe:path.dirname(probe);}catch(error){if(error.code!=="ENOENT")throw error;const parent=path.dirname(probe);if(parent===probe)throw error;probe=parent;}}}
async function ensureDiskSpace(directory,requiredBytes,{statfs=fs.statfs,reserveBytes=8*1024*1024}={}){if(typeof statfs!=="function")return {checked:false};const probe=await nearestExistingDirectory(directory),stat=await statfs(probe),available=Number(stat.bavail)*Number(stat.bsize),required=Math.max(0,Number(requiredBytes)||0)+reserveBytes;if(Number.isFinite(available)&&available<required)throw Object.assign(new Error("Недостаточно свободного места для безопасной операции обмена."),{code:"exchange_disk_space",details:{required_bytes:required,available_bytes:available}});return {checked:true,available_bytes:available,required_bytes:required};}
module.exports={ensureDiskSpace,nearestExistingDirectory};
