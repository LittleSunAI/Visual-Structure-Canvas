"use strict";

const path=require("path");
const os=require("os");
const fs=require("fs/promises");
const {_electron:electron}=require("playwright-core");

async function main(){
  const root=path.resolve(__dirname,".."),stableMode=process.argv.includes("--stable");
  const manifest=stableMode?JSON.parse(await fs.readFile(path.join(root,"releases","stable-release.json"),"utf8")):null;
  const executablePath=stableMode?path.join(root,...manifest.executable.split("/")):require("electron");
  const projectRoot=await fs.mkdtemp(path.join(os.tmpdir(),"vsc-guided-tour-project-"));
  const userData=await fs.mkdtemp(path.join(os.tmpdir(),"vsc-guided-tour-profile-"));
  const stamp=new Date().toISOString().replace(/[:.]/g,"-"),artifactRoot=path.join(root,"artifacts","screenshots","guided-tour",stamp);
  await fs.mkdir(artifactRoot,{recursive:true});
  await fs.writeFile(path.join(projectRoot,"README.md"),"# Учебный проект\n\nПроверка встроенного самоучителя.","utf8");
  const env={...process.env,VSC_UI_AUTOMATION:"1",VSC_TEST_USER_DATA:userData};delete env.ELECTRON_RUN_AS_NODE;
  const application=await electron.launch({executablePath,args:stableMode?[]:[root],cwd:stableMode?path.dirname(executablePath):root,env});
  const mainPage=await application.firstWindow(),rendererErrors=[];
  mainPage.on("pageerror",error=>rendererErrors.push(`main: ${error.stack||error.message}`));

  async function inspect(page,targetSelector,expectedContext){
    return page.evaluate(async({targetSelector,expectedContext})=>{
      await new Promise(resolve=>setTimeout(resolve,220));
      const target=document.querySelector(targetSelector),focus=document.querySelector(".guided-tour-focus"),card=document.querySelector(".guided-tour-card"),path=document.querySelector(".guided-tour-arrow-path");
      const targetRect=target.getBoundingClientRect(),focusRect=focus.getBoundingClientRect(),cardRect=card.getBoundingClientRect();
      const end=path.getPointAtLength(path.getTotalLength()),targetCenter={x:targetRect.left+targetRect.width/2,y:targetRect.top+targetRect.height/2};
      const controller=window.mainGuidedTour||window.taskCenterGuidedTour,current=controller.current();
      return {
        context:current.context,stepId:current.step?.id||null,
        target:{left:targetRect.left,top:targetRect.top,right:targetRect.right,bottom:targetRect.bottom,width:targetRect.width,height:targetRect.height},
        focus:{left:focusRect.left,top:focusRect.top,right:focusRect.right,bottom:focusRect.bottom},
        card:{left:cardRect.left,top:cardRect.top,right:cardRect.right,bottom:cardRect.bottom},
        arrowEnd:{x:end.x,y:end.y},targetCenter,
        overlayVisible:!document.querySelector(".guided-tour").hidden,
        focusContainsTarget:focusRect.left<=targetRect.left&&focusRect.top<=targetRect.top&&focusRect.right>=targetRect.right&&focusRect.bottom>=targetRect.bottom,
        cardInside:cardRect.left>=0&&cardRect.top>=0&&cardRect.right<=innerWidth&&cardRect.bottom<=innerHeight,
        arrowAccurate:Math.hypot(end.x-targetCenter.x,end.y-targetCenter.y)<=2,
        contextCorrect:current.context===expectedContext,
        closeVisible:Boolean(document.querySelector(".guided-tour-close")?.offsetParent),
        nextVisible:Boolean(document.querySelector(".guided-tour-next")?.offsetParent)
      };
    },{targetSelector,expectedContext});
  }
  const assertSnapshot=(name,snapshot)=>{
    if(!snapshot.overlayVisible||!snapshot.focusContainsTarget||!snapshot.cardInside||!snapshot.arrowAccurate||!snapshot.contextCorrect||!snapshot.closeVisible||!snapshot.nextVisible)throw new Error(`${name} tutorial geometry is invalid: ${JSON.stringify(snapshot)}`);
  };

  try{
    await mainPage.setViewportSize({width:1500,height:900});
    await mainPage.waitForFunction(()=>Boolean(window.mainGuidedTour)&&Boolean(window.desktopAPI?.tasks?.openCenter));
    await mainPage.evaluate(async project=>openProject(project),projectRoot);
    await mainPage.waitForFunction(project=>activeProjectPath===project,projectRoot);
    await mainPage.evaluate(()=>{mainGuidedTour.reset("ideas");setWorkspaceView("ideas",{persist:false,transition:false});});

    let blockedClicks=await mainPage.evaluate(()=>{window.__tourBlockedClicks=0;document.getElementById("openProject").addEventListener("click",()=>window.__tourBlockedClicks++);window.__tourBackgroundTicks=0;window.__tourBackgroundTimer=setInterval(()=>window.__tourBackgroundTicks++,20);return window.__tourBlockedClicks;});
    await mainPage.locator("#guidedTourHelp").click();
    await mainPage.waitForSelector(".guided-tour:not([hidden])");
    const ideas=await inspect(mainPage,"#openProject","ideas");assertSnapshot("Ideas",ideas);
    const openRect=await mainPage.locator("#openProject").boundingBox();
    await mainPage.mouse.click(openRect.x+openRect.width/2,openRect.y+openRect.height/2);
    await mainPage.waitForTimeout(90);
    const blockedState=await mainPage.evaluate(()=>({clicks:window.__tourBlockedClicks,ticks:window.__tourBackgroundTicks}));
    if(blockedClicks!==0||blockedState.clicks!==0||blockedState.ticks<2)throw new Error(`Tutorial did not block foreground actions or stopped background work: ${JSON.stringify(blockedState)}`);
    await mainPage.locator(".guided-tour-next").click();
    if((await mainPage.evaluate(()=>mainGuidedTour.current().step?.id))!=="save-project")throw new Error("Next did not advance by one step.");
    await mainPage.locator(".guided-tour-next-group").click();
    const groupStep=await mainPage.evaluate(()=>mainGuidedTour.current().step?.id);
    if(groupStep!=="idea-sidebar")throw new Error(`Next topic opened ${groupStep} instead of the first idea topic.`);
    await mainPage.screenshot({path:path.join(artifactRoot,"01-main-ideas.png"),fullPage:false});
    await mainPage.locator(".guided-tour-close").click();
    const stored=await mainPage.evaluate(()=>mainGuidedTour.readProgress().contexts.ideas);
    if(stored.lastStepId!=="idea-sidebar"||stored.completed)throw new Error(`Progress was not stored: ${JSON.stringify(stored)}`);

    await mainPage.reload();
    await mainPage.waitForFunction(()=>Boolean(window.mainGuidedTour));
    await mainPage.evaluate(()=>setWorkspaceView("ideas",{persist:false,transition:false}));
    await mainPage.locator("#guidedTourHelp").click();
    if((await mainPage.evaluate(()=>mainGuidedTour.current().step?.id))!=="idea-sidebar")throw new Error("Tutorial did not resume from the saved step.");
    await mainPage.locator(".guided-tour-close").click();

    await mainPage.locator("#openInterfaceSettings").click();
    await mainPage.waitForSelector("#interfaceSettingsModal.show");
    await mainPage.locator("[data-guided-tour-context='settings']").click();
    const settings=await inspect(mainPage,".interface-settings-head","settings");assertSnapshot("Settings",settings);
    await mainPage.screenshot({path:path.join(artifactRoot,"02-main-settings.png"),fullPage:false});
    await mainPage.locator(".guided-tour-close").click();
    await mainPage.locator("#closeInterfaceSettings").click();

    const popupPromise=application.waitForEvent("window");
    await mainPage.evaluate(()=>window.desktopAPI.tasks.openCenter());
    const center=await popupPromise;
    center.on("pageerror",error=>rendererErrors.push(`task-center: ${error.stack||error.message}`));
    await center.setViewportSize({width:1440,height:900});
    await center.waitForFunction(()=>Boolean(window.taskCenterGuidedTour));
    await center.evaluate(()=>taskCenterGuidedTour.reset("overview"));
    await center.locator("#taskCenterTourHelp").click();
    const overview=await inspect(center,".brand","overview");assertSnapshot("Task center",overview);
    await center.screenshot({path:path.join(artifactRoot,"03-task-center.png"),fullPage:false});
    await center.locator(".guided-tour-close").click();

    await center.locator("#taskSettings").click();
    await center.waitForSelector("#taskSettingsDialog[open]");
    await center.locator("[data-task-tour-context='task-settings']").click();
    const taskSettings=await inspect(center,"#taskSettingsDialog header","task-settings");assertSnapshot("Task settings",taskSettings);
    await center.locator(".guided-tour-next").click();
    if((await center.evaluate(()=>taskCenterGuidedTour.current().step?.id))!=="settings-tabs")throw new Error("Task settings tutorial did not advance.");
    await center.screenshot({path:path.join(artifactRoot,"04-task-settings.png"),fullPage:false});
    await center.locator(".guided-tour-close").click();
    await center.locator("#taskSettingsDialog header [data-dialog-close]").click();
    await center.waitForTimeout(100);

    await mainPage.evaluate(()=>clearInterval(window.__tourBackgroundTimer));
    if(rendererErrors.length)throw new Error(`Renderer errors:\n${rendererErrors.join("\n\n")}`);
    const report={ok:true,target:stableMode?"stable":"source",releaseId:manifest?.releaseId||null,ideas,settings,overview,taskSettings,blockedState,stored,rendererErrors,artifactRoot};
    await fs.writeFile(path.join(artifactRoot,"report.json"),JSON.stringify(report,null,2),"utf8");
    process.stdout.write(`${JSON.stringify({
      ok:report.ok,
      target:report.target,
      releaseId:report.releaseId,
      ideas:report.ideas,
      settings:report.settings,
      overview:report.overview,
      taskSettings:report.taskSettings,
      blockedState:report.blockedState,
      stored:report.stored,
      artifactRoot:report.artifactRoot
    },null,2)}\n`);
  }finally{
    await application.close();
    await fs.rm(projectRoot,{recursive:true,force:true});
    await fs.rm(userData,{recursive:true,force:true});
  }
}

main().catch(error=>{process.stderr.write(`${error.stack||error.message}\n`);process.exitCode=1;});
