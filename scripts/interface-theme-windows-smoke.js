"use strict";

const path=require("path");
const fs=require("fs/promises");
const {_electron:electron}=require("playwright-core");

async function main(){
  const root=path.resolve(__dirname,"..");
  const stamp=new Date().toISOString().replace(/[:.]/g,"-");
  const output=path.join(root,"artifacts","interface-theme-windows",stamp);
  const project=path.join(output,"project");
  const userData=path.join(output,"user-data");
  await fs.mkdir(project,{recursive:true});
  await fs.writeFile(path.join(project,"sample.js"),"export function themedWindow() { return true; }\n","utf8");
  const env={...process.env,VSC_UI_AUTOMATION:"1"};delete env.ELECTRON_RUN_AS_NODE;
  const application=await electron.launch({executablePath:require("electron"),args:[root,`--user-data-dir=${userData}`],cwd:root,env});
  const main=await application.firstWindow();
  const errors=[];application.on("window",page=>page.on("pageerror",error=>errors.push(error.message)));
  try{
    await main.waitForFunction(()=>Boolean(window.desktopAPI?.tasks?.connectProject));
    await main.evaluate(async projectRoot=>{
      localStorage.setItem("companion_architecture_interface_settings_v1",JSON.stringify({scale:100,textSize:"normal",cardTextSize:"normal",density:"normal",animations:false,themeId:"frost"}));
      applyInterfaceSettings(normalizeInterfaceSettings(JSON.parse(localStorage.getItem(INTERFACE_SETTINGS_KEY))));
      await window.desktopAPI.tasks.connectProject(projectRoot);
      await window.desktopAPI.journal.updateSettings({enabled:true,persistToFile:false,level:"work"});
      await window.desktopAPI.journal.record({level:"work",category:"ui",action:"theme-window",message:"Проверка светлого оформления служебного окна.",details:{theme:"Frost Glass"}});
      await window.desktopAPI.tasks.create({title:"Проверить оформление",description:"Карточка задачи для проверки цветов и читаемости.",status:"queued",executionLevel:"work",modelTemplateId:"builtin-simple",verification:"quick",priority:"normal"});
    },project);
    await main.evaluate(async projectRoot=>{
      await openProject(projectRoot);
      if(workspaceView!=="code")await openCodeMapView();
    },project);
    await main.waitForFunction(()=>document.getElementById("appShell")?.classList.contains("code-map-mode"));
    await main.waitForSelector(".code-map-node",{timeout:120000});
    await main.setViewportSize({width:1440,height:900});
    await main.screenshot({path:path.join(output,"code-map-frost.png")});
    const journalPromise=application.waitForEvent("window");
    await main.locator("#openJournal").click();
    const journal=await journalPromise;
    await journal.setViewportSize({width:1180,height:760});
    await journal.waitForSelector(".entry");
    await journal.screenshot({path:path.join(output,"journal-frost.png")});

    const taskPromise=application.waitForEvent("window");
    await main.locator("#openTaskCenter").click();
    const task=await taskPromise;
    await task.setViewportSize({width:1360,height:820});
    await task.waitForSelector(".task-card");
    await task.locator(".task-card").first().click();
    await task.screenshot({path:path.join(output,"task-center-frost.png")});

    const deletePromise=application.waitForEvent("window");
    await application.evaluate(async({BrowserWindow},file)=>{const win=new BrowserWindow({width:520,height:360,show:true});await win.loadFile(file);},path.join(root,"delete-confirmation.html"));
    const deletion=await deletePromise;
    await deletion.waitForSelector(".dialog");
    await deletion.screenshot({path:path.join(output,"delete-frost.png")});
    const applied=await Promise.all([main,journal,task,deletion].map(page=>page.evaluate(()=>document.documentElement.dataset.uiTheme)));
    if(applied.some(theme=>theme!=="frost"))throw new Error(`Theme did not reach every window: ${JSON.stringify(applied)}`);
    const report={ok:true,output,applied,errors};
    await fs.writeFile(path.join(output,"report.json"),JSON.stringify(report,null,2),"utf8");
    process.stdout.write(`${JSON.stringify(report,null,2)}\n`);
  }finally{await application.close();}
}

main().catch(error=>{process.stderr.write(`${error.stack||error.message}\n`);process.exitCode=1;});
