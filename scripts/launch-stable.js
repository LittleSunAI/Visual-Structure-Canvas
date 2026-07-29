"use strict";

const fs=require("fs");
const path=require("path");
const {spawn}=require("child_process");

const applicationRoot=path.resolve(process.argv[2]||path.join(__dirname,".."));
const manifestPath=path.join(applicationRoot,"releases","stable-release.json");

try{
  const manifest=JSON.parse(fs.readFileSync(manifestPath,"utf8"));
  if(typeof manifest.executable!=="string"||!manifest.executable.trim())throw new Error("The stable release manifest has no executable path.");
  const executable=path.resolve(applicationRoot,manifest.executable);
  const relative=path.relative(applicationRoot,executable);
  if(relative.startsWith("..")||path.isAbsolute(relative))throw new Error("The stable executable path is outside the application folder.");
  if(!fs.existsSync(executable))throw new Error("The stable executable is missing.");
  // Do not pass windowsHide here. For a GUI executable it can make the first
  // Electron BrowserWindow inherit a hidden startup state: the process runs,
  // but the user never sees the application window.
  const child=spawn(executable,[],{cwd:path.dirname(executable),detached:true,stdio:"ignore"});
  child.unref();
}catch(error){
  process.stderr.write(`Stable release was not launched: ${error.message}\n`);
  process.exitCode=1;
}
