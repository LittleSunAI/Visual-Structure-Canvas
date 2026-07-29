"use strict";

const path=require("path");
const fs=require("fs/promises");
const { _electron:electron }=require("playwright-core");

function stamp(){return new Date().toISOString().replace(/[:.]/g,"-");}

async function main(){
  const applicationRoot=path.resolve(__dirname,"..");
  const artifactRoot=path.join(applicationRoot,"artifacts","interface-settings-smoke",stamp());
  const userDataDir=path.join(artifactRoot,"user-data");
  await fs.mkdir(userDataDir,{recursive:true});
  const env={...process.env,VSC_UI_AUTOMATION:"1"};delete env.ELECTRON_RUN_AS_NODE;
  const application=await electron.launch({executablePath:require("electron"),args:[applicationRoot,`--user-data-dir=${userDataDir}`],cwd:applicationRoot,env});
  const page=await application.firstWindow();
  const errors=[];page.on("pageerror",error=>errors.push(error.stack||error.message));
  try{
    await page.waitForSelector("#openInterfaceSettings");
    await page.waitForTimeout(350);
    await page.evaluate(()=>{
      setWorkspaceView("idea",{persist:false});
      state.nodes=[{id:"interface-settings-card-smoke",type:"system",category:"Проверка",title:"Размер карточки",description:"Контрольный текст",details:["Контрольная строка"],x:240,y:180,expanded:false}];
      renderNodes();
    });
    const initial=await page.evaluate(()=>({
      settings:{...interfaceSettings},
      scale:getComputedStyle(document.documentElement).getPropertyValue("--ui-interface-scale").trim(),
      font:getComputedStyle(document.documentElement).getPropertyValue("--ui-font-adjust").trim(),
      cardFont:getComputedStyle(document.documentElement).getPropertyValue("--card-font-adjust").trim(),
      density:document.documentElement.dataset.uiDensity,
      codexPanelLayout:document.documentElement.dataset.codexPanelLayout,
      animations:document.documentElement.dataset.uiAnimations,
      grid:document.documentElement.dataset.uiGrid,
      gridImage:getComputedStyle(viewport).backgroundImage,
      canvasZoom:state.canvas.zoom,
      card:(()=>{const card=document.querySelector(".node"),title=card?.querySelector(".node-title");return card?{width:card.offsetWidth,height:card.offsetHeight,titleFont:parseFloat(getComputedStyle(title).fontSize)}:null;})()
    }));
    await page.locator("#openInterfaceSettings").click();
    await page.waitForSelector("#interfaceSettingsModal.show");
    const modalDefault=await page.evaluate(()=>({
      scale:interfaceScale.value,text:interfaceTextSize.value,cardText:interfaceCardTextSize.value,density:interfaceDensity.value,
      codexPanelLayout:interfaceCodexPanelLayout.value,animations:interfaceAnimations.checked,grid:interfaceCanvasGrid.checked,inside:interfaceSettingsModal.querySelector(".interface-settings-card").getBoundingClientRect()
    }));
    await page.locator("#interfaceScale").fill("130");
    await page.locator("#interfaceTextSize").selectOption("extra");
    await page.locator("#interfaceCardTextSize").selectOption("extra");
    await page.locator("#interfaceDensity").selectOption("spacious");
    await page.locator("#interfaceCodexPanelLayout").selectOption("full");
    await page.locator("#interfaceAnimations").uncheck();
    await page.locator("#interfaceCanvasGrid").uncheck();
    await page.locator("#saveInterfaceSettings").click();
    await page.waitForTimeout(200);
    const enlarged=await page.evaluate(()=>({
      settings:{...interfaceSettings},
      stored:JSON.parse(localStorage.getItem(INTERFACE_SETTINGS_KEY)),
      scale:getComputedStyle(document.documentElement).getPropertyValue("--ui-interface-scale").trim(),
      font:getComputedStyle(document.documentElement).getPropertyValue("--ui-font-adjust").trim(),
      cardFont:getComputedStyle(document.documentElement).getPropertyValue("--card-font-adjust").trim(),
      density:document.documentElement.dataset.uiDensity,
      codexPanelLayout:document.documentElement.dataset.codexPanelLayout,
      animations:document.documentElement.dataset.uiAnimations,
      grid:document.documentElement.dataset.uiGrid,
      ideaGridImage:getComputedStyle(viewport).backgroundImage,
      codeGridImage:getComputedStyle(document.querySelector(".code-map-graph-stage")||viewport).backgroundImage,
      canvasZoom:state.canvas.zoom,
      card:(()=>{const card=document.querySelector(".node"),title=card?.querySelector(".node-title");return card?{width:card.offsetWidth,height:card.offsetHeight,titleFont:parseFloat(getComputedStyle(title).fontSize)}:null;})(),
      viewport:{width:innerWidth,height:innerHeight},
      documentWidth:document.documentElement.scrollWidth,
      toolbarItems:[...document.querySelector(".toolbar").children].filter(element=>getComputedStyle(element).display!=="none").map(element=>{const rect=element.getBoundingClientRect();return {id:element.id||element.className,left:rect.left,right:rect.right,top:rect.top,bottom:rect.bottom};})
    }));
    const enlargedTitlebar=await page.evaluate(()=>window.desktopAPI.ui.setTitleBarTheme({color:window.InterfaceThemes.byId[interfaceSettings.themeId].panel,symbolColor:window.InterfaceThemes.byId[interfaceSettings.themeId].text}));
    await page.locator("#openInterfaceSettings").click();
    await page.waitForTimeout(250);
    const enlargedModal=await page.locator(".interface-settings-card").boundingBox();
    const enlargedFooter=await page.locator(".interface-settings-footer").boundingBox();
    const enlargedModalDiagnostics=await page.evaluate(()=>{
      const card=document.querySelector(".interface-settings-card"),body=document.querySelector(".interface-settings-body"),footer=document.querySelector(".interface-settings-footer");
      const cardRect=card.getBoundingClientRect(),bodyRect=body.getBoundingClientRect(),footerRect=footer.getBoundingClientRect();
      const hit=document.elementFromPoint(footerRect.left+footerRect.width/2,footerRect.top+footerRect.height/2);
      return {card:{top:cardRect.top,bottom:cardRect.bottom},body:{top:bodyRect.top,bottom:bodyRect.bottom,clientHeight:body.clientHeight,scrollHeight:body.scrollHeight},footer:{top:footerRect.top,bottom:footerRect.bottom},hit:hit?.className||hit?.id||hit?.tagName||""};
    });
    await page.screenshot({path:path.join(artifactRoot,"interface-settings-large.png"),fullPage:false});
    await page.locator(".interface-settings-footer").screenshot({path:path.join(artifactRoot,"interface-settings-large-footer.png")});
    await page.reload();
    await page.waitForSelector("#openInterfaceSettings");
    await page.waitForTimeout(350);
    await page.evaluate(()=>{
      setWorkspaceView("idea",{persist:false});
      state.nodes=[{id:"interface-settings-card-smoke",type:"system",category:"Проверка",title:"Размер карточки",description:"Контрольный текст",details:["Контрольная строка"],x:240,y:180,expanded:false}];
      renderNodes();
    });
    const restored=await page.evaluate(()=>({settings:{...interfaceSettings},scale:getComputedStyle(document.documentElement).getPropertyValue("--ui-interface-scale").trim(),font:getComputedStyle(document.documentElement).getPropertyValue("--ui-font-adjust").trim(),cardFont:getComputedStyle(document.documentElement).getPropertyValue("--card-font-adjust").trim(),grid:document.documentElement.dataset.uiGrid,codexPanelLayout:document.documentElement.dataset.codexPanelLayout,gridImage:getComputedStyle(viewport).backgroundImage}));
    await page.locator("#openInterfaceSettings").click();
    await page.locator("#resetInterfaceSettings").click();
    const resetDraft=await page.evaluate(()=>({scale:interfaceScale.value,text:interfaceTextSize.value,cardText:interfaceCardTextSize.value,density:interfaceDensity.value,codexPanelLayout:interfaceCodexPanelLayout.value,animations:interfaceAnimations.checked,grid:interfaceCanvasGrid.checked,applied:{...interfaceSettings}}));
    await page.locator("#saveInterfaceSettings").click();
    await page.waitForTimeout(200);
    const reset=await page.evaluate(()=>({
      settings:{...interfaceSettings},
      stored:JSON.parse(localStorage.getItem(INTERFACE_SETTINGS_KEY)),
      scale:getComputedStyle(document.documentElement).getPropertyValue("--ui-interface-scale").trim(),
      font:getComputedStyle(document.documentElement).getPropertyValue("--ui-font-adjust").trim(),
      cardFont:getComputedStyle(document.documentElement).getPropertyValue("--card-font-adjust").trim(),
      density:document.documentElement.dataset.uiDensity,
      codexPanelLayout:document.documentElement.dataset.codexPanelLayout,
      animations:document.documentElement.dataset.uiAnimations,
      grid:document.documentElement.dataset.uiGrid,
      gridImage:getComputedStyle(viewport).backgroundImage,
      canvasZoom:state.canvas.zoom,
      card:(()=>{const card=document.querySelector(".node"),title=card?.querySelector(".node-title");return card?{width:card.offsetWidth,height:card.offsetHeight,titleFont:parseFloat(getComputedStyle(title).fontSize)}:null;})()
    }));
    const resetTitlebar=await page.evaluate(()=>window.desktopAPI.ui.setTitleBarTheme({color:window.InterfaceThemes.byId[interfaceSettings.themeId].panel,symbolColor:window.InterfaceThemes.byId[interfaceSettings.themeId].text}));
    await page.locator("#openInterfaceSettings").click();
    await page.screenshot({path:path.join(artifactRoot,"interface-settings-default.png"),fullPage:false});
    const modalRect=await page.locator(".interface-settings-card").boundingBox();
    const viewport=page.viewportSize()||await page.evaluate(()=>({width:innerWidth,height:innerHeight}));
    if(JSON.stringify(initial.settings)!==JSON.stringify({scale:100,textSize:"normal",cardTextSize:"normal",density:"normal",animations:true,showGrid:true,themeId:"standard",codexPanelLayout:"center"})||initial.scale!=="1"||initial.font!=="0px"||initial.cardFont!=="0px"||initial.density!=="normal"||initial.codexPanelLayout!=="center"||initial.animations!=="on"||initial.grid!=="on"||initial.gridImage==="none")throw new Error(`Current interface defaults changed: ${JSON.stringify(initial)}`);
    if(modalDefault.scale!=="100"||modalDefault.text!=="normal"||modalDefault.cardText!=="normal"||modalDefault.density!=="normal"||modalDefault.codexPanelLayout!=="center"||modalDefault.animations!==true||modalDefault.grid!==true)throw new Error(`Modal did not open with current defaults: ${JSON.stringify(modalDefault)}`);
    if(enlarged.scale!=="1.3"||enlarged.font!=="4px"||enlarged.cardFont!=="4px"||enlarged.density!=="spacious"||enlarged.codexPanelLayout!=="full"||enlarged.animations!=="off"||enlarged.grid!=="off"||enlarged.ideaGridImage!=="none"||enlarged.codeGridImage!=="none"||enlarged.settings.scale!==130||enlarged.settings.cardTextSize!=="extra"||enlarged.settings.showGrid!==false||enlarged.settings.codexPanelLayout!=="full"||enlarged.stored.scale!==130||enlarged.stored.cardTextSize!=="extra"||enlarged.stored.showGrid!==false||enlarged.stored.codexPanelLayout!=="full"||enlarged.canvasZoom!==initial.canvasZoom)throw new Error(`Custom settings were not applied independently: ${JSON.stringify(enlarged)}`);
    if(!enlargedTitlebar.applied||enlargedTitlebar.height!==39)throw new Error(`Native title bar did not follow 130% interface scale: ${JSON.stringify(enlargedTitlebar)}`);
    if(initial.card&&(!enlarged.card||enlarged.card.width<=initial.card.width||enlarged.card.height<=initial.card.height||enlarged.card.titleFont<=initial.card.titleFont))throw new Error(`Card text setting did not enlarge the card and its text together: ${JSON.stringify({initial:initial.card,enlarged:enlarged.card})}`);
    const escapedToolbarItem=enlarged.toolbarItems.find(item=>item.left<0||item.right>enlarged.viewport.width||item.top<0||item.bottom>enlarged.viewport.height);
    if(escapedToolbarItem||enlarged.documentWidth>enlarged.viewport.width)throw new Error(`Large interface pushed toolbar controls outside the window: ${JSON.stringify({escapedToolbarItem,enlarged})}`);
    if(!enlargedModal||enlargedModal.x<0||enlargedModal.y<0||enlargedModal.x+enlargedModal.width>enlarged.viewport.width||enlargedModal.y+enlargedModal.height>enlarged.viewport.height)throw new Error(`Large settings modal does not fit the window: ${JSON.stringify({enlargedModal,viewport:enlarged.viewport})}`);
    if(!enlargedFooter||enlargedFooter.y<enlargedModal.y||enlargedFooter.y+enlargedFooter.height>enlargedModal.y+enlargedModal.height)throw new Error(`Large settings modal hid its Save controls: ${JSON.stringify({enlargedModal,enlargedFooter})}`);
    if(!/interface-settings-footer/.test(enlargedModalDiagnostics.hit))throw new Error(`Scrollable settings content covered the fixed footer: ${JSON.stringify(enlargedModalDiagnostics)}`);
    if(restored.settings.scale!==130||restored.settings.textSize!=="extra"||restored.settings.cardTextSize!=="extra"||restored.settings.showGrid!==false||restored.settings.codexPanelLayout!=="full"||restored.scale!=="1.3"||restored.font!=="4px"||restored.cardFont!=="4px"||restored.grid!=="off"||restored.codexPanelLayout!=="full"||restored.gridImage!=="none")throw new Error(`Settings did not survive reload: ${JSON.stringify(restored)}`);
    if(resetDraft.scale!=="100"||resetDraft.text!=="normal"||resetDraft.cardText!=="normal"||resetDraft.density!=="normal"||resetDraft.codexPanelLayout!=="center"||resetDraft.animations!==true||resetDraft.grid!==true||resetDraft.applied.scale!==130||resetDraft.applied.showGrid!==false||resetDraft.applied.codexPanelLayout!=="full")throw new Error(`Reset changed the live interface before Save: ${JSON.stringify(resetDraft)}`);
    if(JSON.stringify(reset.settings)!==JSON.stringify({scale:100,textSize:"normal",cardTextSize:"normal",density:"normal",animations:true,showGrid:true,themeId:"standard",codexPanelLayout:"center"})||JSON.stringify(reset.stored)!==JSON.stringify(reset.settings)||reset.scale!=="1"||reset.font!=="0px"||reset.cardFont!=="0px"||reset.density!=="normal"||reset.codexPanelLayout!=="center"||reset.animations!=="on"||reset.grid!=="on"||reset.gridImage==="none"||reset.canvasZoom!==initial.canvasZoom)throw new Error(`Reset did not restore the captured current appearance: ${JSON.stringify(reset)}`);
    if(!resetTitlebar.applied||resetTitlebar.height!==30)throw new Error(`Native title bar did not return to 100% interface scale: ${JSON.stringify(resetTitlebar)}`);
    if(initial.card&&reset.card&&(reset.card.width!==initial.card.width||reset.card.height!==initial.card.height||reset.card.titleFont!==initial.card.titleFont))throw new Error(`Reset did not restore the exact original card geometry: ${JSON.stringify({initial:initial.card,reset:reset.card})}`);
    if(!modalRect||modalRect.x<0||modalRect.y<0||modalRect.x+modalRect.width>viewport.width||modalRect.y+modalRect.height>viewport.height)throw new Error(`Settings modal does not fit the window: ${JSON.stringify({modalRect,viewport})}`);
    if(errors.length)throw new Error(`Renderer errors:\n${errors.join("\n")}`);
    const report={ok:true,artifactRoot,initial,enlarged,enlargedTitlebar,enlargedModal,enlargedFooter,enlargedModalDiagnostics,restored,reset,resetTitlebar,modalRect,viewport};
    await fs.writeFile(path.join(artifactRoot,"report.json"),JSON.stringify(report,null,2),"utf8");
    process.stdout.write(`${JSON.stringify(report,null,2)}\n`);
  }finally{await application.close();}
}

main().catch(error=>{process.stderr.write(`${error.stack||error.message}\n`);process.exitCode=1;});
