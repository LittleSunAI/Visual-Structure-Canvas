const path=require("path");
const fs=require("fs/promises");
const {_electron:electron}=require("playwright-core");

async function main(){
  const root=path.resolve(__dirname,"..");
  const stable=process.argv.includes("--stable");
  const manifest=stable?JSON.parse(await fs.readFile(path.join(root,"releases","stable-release.json"),"utf8")):null;
  const executable=stable?path.join(root,...manifest.executable.split("/")):require("electron");
  const projectRoot=path.join(root,"artifacts","app-shutdown-smoke",`project-${Date.now()}`);
  await fs.mkdir(projectRoot,{recursive:true});
  const env={...process.env,VSC_UI_AUTOMATION:"1"};delete env.ELECTRON_RUN_AS_NODE;
  const application=await electron.launch({executablePath:executable,args:stable?[]:[root],cwd:stable?path.dirname(executable):root,env});
  let closed=false;
  try{
    const mainWindow=await application.firstWindow();
    await mainWindow.waitForFunction(()=>Boolean(window.desktopAPI?.tasks?.connectProject),null,{timeout:30000});
    await mainWindow.evaluate(project=>window.desktopAPI.tasks.connectProject(project),projectRoot);
    const centerPromise=application.waitForEvent("window");
    await mainWindow.evaluate(()=>window.desktopAPI.tasks.openCenter());
    const center=await centerPromise;
    await center.waitForURL(/task-center\.html/);
    const centerClosed=center.waitForEvent("close",{timeout:15000});
    const applicationClosed=application.waitForEvent("close",{timeout:15000});
    await mainWindow.evaluate(()=>window.desktopAPI.ui.windowControl("close"));
    await Promise.all([centerClosed,applicationClosed]);
    closed=true;
    process.stdout.write(`${JSON.stringify({ok:true,releaseId:manifest?.releaseId||"source",projectRoot,centerClosed:true,applicationClosed:true},null,2)}\n`);
  }finally{
    if(!closed)await application.close().catch(()=>{});
  }
}

main().catch(error=>{process.stderr.write(`${error.stack||error.message}\n`);process.exitCode=1;});
