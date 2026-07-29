"use strict";

const path=require("path");
const os=require("os");
const fs=require("fs/promises");
const {_electron:electron}=require("playwright-core");

async function main(){
  const root=path.resolve(__dirname,"..");
  const stableMode=process.argv.includes("--stable");
  const manifest=stableMode?JSON.parse(await fs.readFile(path.join(root,"releases","stable-release.json"),"utf8")):null;
  const executablePath=stableMode?path.join(root,...manifest.executable.split("/")):require("electron");
  const projectRoot=await fs.mkdtemp(path.join(os.tmpdir(),"vsc-chat-control-strip-"));
  const stamp=new Date().toISOString().replace(/[:.]/g,"-");
  const artifactRoot=path.join(root,"artifacts","screenshots","chat-control-strip",stamp);
  await fs.mkdir(artifactRoot,{recursive:true});
  const env={...process.env,VSC_UI_AUTOMATION:"1"};delete env.ELECTRON_RUN_AS_NODE;
  const application=await electron.launch({
    executablePath,
    args:stableMode?[]:[root],
    cwd:stableMode?path.dirname(executablePath):root,
    env
  });
  const page=await application.firstWindow();
  const rendererErrors=[];
  page.on("pageerror",error=>rendererErrors.push(error.stack||error.message));

  async function capture(name,width){
    await page.setViewportSize({width,height:760});
    await page.waitForTimeout(180);
    const snapshot=await page.evaluate(()=>{
      const strip=document.querySelector(".codex-chat-control-strip");
      const selectors=[".codex-chat-title",".codex-thread-controls","#codexModel","#codexReasoning","#codexAccess","#codexManagedMode","#codexManagedProfile","#codexModelTemplate","#codexModelTemplateSettings","#codexVerificationProfile","#codexManualVerification","#codexChatStatus"];
      const rect=element=>{
        const box=element.getBoundingClientRect();
        return {left:box.left,right:box.right,top:box.top,bottom:box.bottom,width:box.width,height:box.height};
      };
      const stripRect=rect(strip);
      const items=selectors.map(selector=>({selector,...rect(document.querySelector(selector))})).filter(item=>item.width>0&&item.height>0);
      const rowTops=[];
      for(const item of items){
        const centerY=item.top+item.height/2;
        const row=rowTops.find(top=>Math.abs(top-centerY)<=5);
        if(row===undefined)rowTops.push(centerY);
      }
      rowTops.sort((a,b)=>a-b);
      const rows=rowTops.map(top=>{
        const members=items.filter(item=>Math.abs(item.top+item.height/2-top)<=5);
        const left=Math.min(...members.map(item=>item.left));
        const right=Math.max(...members.map(item=>item.right));
        return {top,left,right,center:(left+right)/2,members:members.map(item=>item.selector)};
      });
      const status=rect(document.querySelector("#codexChatStatus"));
      const chatPanel=rect(document.querySelector("#codexChatPanel"));
      const controlBarElement=document.querySelector(".codex-chat-header");
      const controlBar=rect(controlBarElement);
      const controlBarStyle=getComputedStyle(controlBarElement);
      const sidebar=rect(document.querySelector("#leftSidebar"));
      const inspector=rect(document.querySelector("#inspector"));
      const workspace=rect(document.querySelector(".workspace"));
      return {
        strip:stripRect,
        items,
        rows,
        status,
        chatPanel,
        controlBar,
        controlPadding:{
          top:Number.parseFloat(controlBarStyle.paddingTop),
          bottom:Number.parseFloat(controlBarStyle.paddingBottom)
        },
        sidebar,
        inspector,
        workspace,
        noOverflow:items.every(item=>item.left>=stripRect.left-1&&item.right<=stripRect.right+1),
        centered:rows.every(row=>Math.abs(row.center-(stripRect.left+stripRect.right)/2)<=18),
        fullWidth:controlBar.left<=1&&controlBar.right>=innerWidth-1,
        headerBetweenPanels:controlBar.left>=workspace.left-1&&controlBar.right<=workspace.right+1,
        panelsAboveControls:[sidebar,inspector,workspace].every(item=>item.bottom<=controlBar.top+1),
        sidePanelsReachBottom:sidebar.bottom>=innerHeight-1&&inspector.bottom>=innerHeight-1,
        controlBarInsideWorkspace:controlBar.left>=workspace.left-1&&controlBar.right<=workspace.right+1&&Math.abs(controlBar.bottom-workspace.bottom)<=1,
        chatInsideWorkspace:chatPanel.left>=workspace.left-1&&chatPanel.right<=workspace.right+1&&chatPanel.bottom<=workspace.bottom+1,
        chatBetweenPanels:chatPanel.left>=sidebar.right-1&&chatPanel.right<=inspector.left+1&&chatPanel.bottom<=controlBar.top+1,
        smartMemoryEnabled:document.querySelector("#codexManagedMode").getAttribute("aria-pressed")==="true",
        normalRouteVisible:!document.querySelector(".codex-chat-models").hidden,
        managedRouteVisible:!document.querySelector("#codexManagedOptions").hidden,
        layoutMode:document.documentElement.dataset.codexPanelLayout
      };
    });
    const screenshot=path.join(artifactRoot,`${name}.png`);
    await page.screenshot({path:screenshot,fullPage:false});
    return {...snapshot,screenshot};
  }

  try{
    await page.setViewportSize({width:1500,height:760});
    await page.waitForFunction(()=>Boolean(window.desktopAPI?.codex?.getManagedMode)&&typeof openProject==="function");
    await page.evaluate(async project=>openProject(project),projectRoot);
    await page.waitForFunction(project=>activeProjectPath===project,projectRoot);
    if(await page.locator("#codexManagedMode").getAttribute("aria-pressed")==="true")await page.locator("#codexManagedMode").click();
    await page.waitForSelector(".codex-chat-models:not([hidden])");

    const centerNormal=await capture("01-center-normal",1800);
    if(centerNormal.layoutMode!=="center"||centerNormal.fullWidth||!centerNormal.headerBetweenPanels||!centerNormal.controlBarInsideWorkspace||!centerNormal.sidePanelsReachBottom||!centerNormal.chatInsideWorkspace||!centerNormal.normalRouteVisible||centerNormal.managedRouteVisible||centerNormal.smartMemoryEnabled||!centerNormal.noOverflow||!centerNormal.centered||centerNormal.rows.length!==1||centerNormal.controlPadding.top<5||centerNormal.controlPadding.bottom<5)throw new Error(`Centered normal-chat strip is invalid: ${JSON.stringify(centerNormal)}`);

    await page.locator("#codexManagedMode").click();
    await page.waitForSelector("#codexManagedOptions:not([hidden])");

    const centerManaged=await capture("02-center-managed",1800);
    const centerNarrow=await capture("03-center-narrow",1080);
    if(centerManaged.layoutMode!=="center"||centerManaged.fullWidth||!centerManaged.headerBetweenPanels||!centerManaged.controlBarInsideWorkspace||!centerManaged.sidePanelsReachBottom||!centerManaged.chatInsideWorkspace||centerManaged.normalRouteVisible||!centerManaged.managedRouteVisible||!centerManaged.smartMemoryEnabled||!centerManaged.noOverflow||!centerManaged.centered||centerManaged.rows.length<1||centerManaged.rows.length>2)throw new Error(`Centered managed strip is invalid: ${JSON.stringify(centerManaged)}`);
    if(centerNarrow.layoutMode!=="center"||!centerNarrow.headerBetweenPanels||!centerNarrow.controlBarInsideWorkspace||!centerNarrow.sidePanelsReachBottom||!centerNarrow.chatInsideWorkspace||centerNarrow.normalRouteVisible||!centerNarrow.managedRouteVisible||!centerNarrow.noOverflow||!centerNarrow.centered||centerNarrow.rows.length<2)throw new Error(`Narrow centered strip is invalid: ${JSON.stringify(centerNarrow)}`);
    const centerExpanded=await page.evaluate(() => ({
      iconTransform:getComputedStyle(document.querySelector(".chat-panel-toggle-icon")).transform
    }));
    await page.locator("#toggleCodexChat").click();
    await page.waitForTimeout(220);
    const centerCollapsed=await page.evaluate(() => ({
      open:!document.querySelector("#workspaceBody").classList.contains("codex-collapsed"),
      ariaExpanded:document.querySelector("#toggleCodexChat").getAttribute("aria-expanded"),
      label:document.querySelector("#toggleCodexChat").getAttribute("aria-label"),
      panelVisible:document.querySelector("#codexChatPanel").getClientRects().length>0,
      controlsVisible:document.querySelector(".codex-chat-header").getClientRects().length>0,
      toggleVisible:document.querySelector("#toggleCodexChat").getClientRects().length>0,
      sidePanelsReachBottom:["#leftSidebar","#inspector"].every(selector=>document.querySelector(selector).getBoundingClientRect().bottom>=innerHeight-1),
      iconTransform:getComputedStyle(document.querySelector(".chat-panel-toggle-icon")).transform
    }));
    await page.screenshot({path:path.join(artifactRoot,"04-center-collapsed.png"),fullPage:false});
    if(centerCollapsed.open||centerCollapsed.ariaExpanded!=="false"||centerCollapsed.panelVisible||centerCollapsed.controlsVisible||!centerCollapsed.toggleVisible||!centerCollapsed.sidePanelsReachBottom||centerCollapsed.iconTransform===centerExpanded.iconTransform)throw new Error(`Centered panel did not collapse completely: ${JSON.stringify(centerCollapsed)}`);
    await page.locator("#toggleCodexChat").click();
    await page.waitForTimeout(220);

    await page.evaluate(()=>applyInterfaceSettings({...interfaceSettings,codexPanelLayout:"full"}));
    await page.waitForFunction(()=>document.documentElement.dataset.codexPanelLayout==="full");
    const fullWide=await capture("04-full-wide",1800);
    const fullNarrow=await capture("05-full-narrow",1080);
    if(fullWide.layoutMode!=="full"||!fullWide.fullWidth||fullWide.headerBetweenPanels||fullWide.normalRouteVisible||!fullWide.managedRouteVisible||!fullWide.noOverflow||!fullWide.centered||!fullWide.panelsAboveControls||!fullWide.chatBetweenPanels||fullWide.rows.length!==1)throw new Error(`Full-width managed strip is invalid: ${JSON.stringify(fullWide)}`);
    if(fullNarrow.layoutMode!=="full"||!fullNarrow.fullWidth||fullNarrow.normalRouteVisible||!fullNarrow.managedRouteVisible||!fullNarrow.noOverflow||!fullNarrow.centered||fullNarrow.rows.length<2)throw new Error(`Narrow full-width strip is invalid: ${JSON.stringify(fullNarrow)}`);
    await page.locator("#codexManagedMode").click();
    await page.waitForSelector(".codex-chat-models:not([hidden])");
    const fullNormalRestored=await capture("06-full-normal-restored",1080);
    if(fullNormalRestored.smartMemoryEnabled||!fullNormalRestored.normalRouteVisible||fullNormalRestored.managedRouteVisible||!fullNormalRestored.fullWidth||!fullNormalRestored.noOverflow||!fullNormalRestored.centered)throw new Error(`Normal chat controls were not restored: ${JSON.stringify(fullNormalRestored)}`);
    const expanded=await page.evaluate(()=>({
      open:!document.querySelector("#workspaceBody").classList.contains("codex-collapsed"),
      ariaExpanded:document.querySelector("#toggleCodexChat").getAttribute("aria-expanded"),
      iconTransform:getComputedStyle(document.querySelector(".chat-panel-toggle-icon")).transform
    }));
    await page.locator("#toggleCodexChat").click();
    await page.waitForTimeout(220);
    const collapsed=await page.evaluate(()=>({
      open:!document.querySelector("#workspaceBody").classList.contains("codex-collapsed"),
      ariaExpanded:document.querySelector("#toggleCodexChat").getAttribute("aria-expanded"),
      iconTransform:getComputedStyle(document.querySelector(".chat-panel-toggle-icon")).transform,
      historyVisible:document.querySelector("#codexChatHistory").getClientRects().length>0,
      composerVisible:document.querySelector(".codex-composer").getClientRects().length>0,
      controlsVisible:document.querySelector(".codex-chat-header").getClientRects().length>0,
      controlsHeight:document.querySelector(".codex-chat-header").getBoundingClientRect().height,
      toggleVisible:getComputedStyle(document.querySelector("#toggleCodexChat")).display!=="none"&&document.querySelector("#toggleCodexChat").getClientRects().length>0
    }));
    await page.screenshot({path:path.join(artifactRoot,"07-full-collapsed.png"),fullPage:false});
    await page.locator("#toggleCodexChat").click();
    await page.waitForTimeout(220);
    const restored=await page.evaluate(()=>({
      open:!document.querySelector("#workspaceBody").classList.contains("codex-collapsed"),
      ariaExpanded:document.querySelector("#toggleCodexChat").getAttribute("aria-expanded"),
      panelVisible:getComputedStyle(document.querySelector("#codexChatPanel")).display!=="none",
      iconTransform:getComputedStyle(document.querySelector(".chat-panel-toggle-icon")).transform
    }));
    if(!expanded.open||expanded.ariaExpanded!=="true"||collapsed.open||collapsed.ariaExpanded!=="false"||collapsed.historyVisible||collapsed.composerVisible||!collapsed.controlsVisible||collapsed.controlsHeight<=0||!collapsed.toggleVisible||collapsed.iconTransform===expanded.iconTransform)throw new Error(`Chat collapse state is invalid: ${JSON.stringify({expanded,collapsed})}`);
    if(!restored.open||restored.ariaExpanded!=="true"||!restored.panelVisible||restored.iconTransform!==expanded.iconTransform)throw new Error(`Chat restore state is invalid: ${JSON.stringify({expanded,restored})}`);
    if(rendererErrors.length)throw new Error(`Renderer errors:\n${rendererErrors.join("\n\n")}`);
    const report={ok:true,target:stableMode?"stable":"source",releaseId:manifest?.releaseId||null,centerNormal,centerManaged,centerNarrow,centerCollapsed,fullWide,fullNarrow,fullNormalRestored,expanded,collapsed,restored,rendererErrors,artifactRoot};
    await fs.writeFile(path.join(artifactRoot,"report.json"),JSON.stringify(report,null,2),"utf8");
    process.stdout.write(`${JSON.stringify(report,null,2)}\n`);
  }finally{
    await application.close();
    await fs.rm(projectRoot,{recursive:true,force:true});
  }
}

main().catch(error=>{process.stderr.write(`${error.stack||error.message}\n`);process.exitCode=1;});
