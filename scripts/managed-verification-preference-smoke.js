"use strict";

const path=require("path");
const os=require("os");
const fs=require("fs/promises");
const { _electron:electron }=require("playwright-core");

async function main(){
  const applicationRoot=path.resolve(__dirname,"..");
  const packagedExecutable=process.argv[2]?path.resolve(process.argv[2]):null;
  const projectRoot=await fs.mkdtemp(path.join(os.tmpdir(),"vsc-managed-verification-"));
  const artifactRoot=path.join(applicationRoot,"artifacts","managed-verification-preference");
  await fs.mkdir(artifactRoot,{recursive:true});
  const environment={...process.env,VSC_UI_AUTOMATION:"1"};delete environment.ELECTRON_RUN_AS_NODE;
  const application=await electron.launch({
    executablePath:packagedExecutable||require("electron"),
    args:packagedExecutable?[]:[applicationRoot],
    cwd:packagedExecutable?path.dirname(packagedExecutable):applicationRoot,
    env:environment
  });
  const page=await application.firstWindow(),rendererErrors=[];
  page.on("pageerror",error=>rendererErrors.push(error.stack||error.message));
  try{
    await page.setViewportSize({width:1440,height:900});
    await page.waitForFunction(()=>Boolean(window.desktopAPI?.codex?.getManagedMode));
    await page.evaluate(async root=>openProject(root),projectRoot);
    await page.waitForFunction(root=>activeProjectPath===root,projectRoot);
    await page.locator("#codexManagedMode").click();
    await page.waitForSelector("#codexManagedOptions:not([hidden])");
    const initial=await page.evaluate(()=>window.desktopAPI.codex.getManagedMode());
    if(initial.manualVerification!==false)throw new Error(`New managed mode did not default to automatic checks: ${JSON.stringify(initial)}`);
    const labels=await page.locator("#codexManualVerification option").allTextContents();
    if(labels.join("|")!=="Участие в проверке: Только ИИ|Участие в проверке: Пользователь + ИИ")throw new Error(`Unexpected verification participation labels: ${JSON.stringify(labels)}`);

    await page.locator("#codexManualVerification").selectOption("on");
    await page.waitForFunction(async()=>Boolean((await window.desktopAPI.codex.getManagedMode()).manualVerification));
    await page.waitForTimeout(220);
    const assisted=await page.evaluate(()=>window.desktopAPI.codex.getManagedMode());
    if(!assisted.manualVerification){const ui=await page.evaluate(()=>({value:codexManualVerification.value,disabled:codexManualVerification.disabled,visible:!codexManagedOptions.hidden}));throw new Error(`The user-and-AI participation preference was not persisted: ${JSON.stringify({assisted,ui})}`);}
    await page.screenshot({path:path.join(artifactRoot,"01-user-and-ai.png"),fullPage:false});

    await page.reload();
    await page.waitForFunction(root=>activeProjectPath===root,projectRoot,{timeout:30000});
    await page.waitForFunction(()=>document.getElementById("codexManualVerification")?.value==="on");
    const restored=await page.evaluate(()=>({
      mode:codexManualVerification.value,
      visible:!codexManagedOptions.hidden,
      select:codexManualVerification.getBoundingClientRect().toJSON(),
      panel:codexChatPanel.getBoundingClientRect().toJSON()
    }));
    if(restored.mode!=="on"||!restored.visible||restored.select.right>restored.panel.right+1)throw new Error(`The restored preference is not visible or does not fit: ${JSON.stringify(restored)}`);

    await page.locator("#codexManualVerification").selectOption("off");
    await page.waitForFunction(async()=>!(await window.desktopAPI.codex.getManagedMode()).manualVerification);
    await page.waitForTimeout(180);
    const automatic=await page.evaluate(()=>window.desktopAPI.codex.getManagedMode());
    if(automatic.manualVerification)throw new Error("Automatic-only verification was not persisted.");
    if(rendererErrors.length)throw new Error(`Renderer errors:\n${rendererErrors.join("\n\n")}`);
    process.stdout.write(`${JSON.stringify({ok:true,packaged:Boolean(packagedExecutable),labels,initial,assisted,restored,automatic,artifactRoot},null,2)}\n`);
  }finally{
    await application.close();
    await fs.rm(projectRoot,{recursive:true,force:true});
  }
}

main().catch(error=>{process.stderr.write(`${error.stack||error.message}\n`);process.exitCode=1;});
