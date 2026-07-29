"use strict";

const path=require("path");
const fs=require("fs/promises");
const {_electron:electron}=require("playwright-core");

function stamp(){return new Date().toISOString().replace(/[:.]/g,"-");}

async function main(){
  const root=path.resolve(__dirname,"..");
  const output=path.join(root,"artifacts","interface-theme-motion",stamp());
  const userData=path.join(output,"user-data");
  await fs.mkdir(output,{recursive:true});
  const env={...process.env,VSC_UI_AUTOMATION:"1"};delete env.ELECTRON_RUN_AS_NODE;
  const application=await electron.launch({executablePath:require("electron"),args:[root,`--user-data-dir=${userData}`],cwd:root,env});
  const page=await application.firstWindow();
  const errors=[];page.on("pageerror",error=>errors.push(error.stack||error.message));
  try{
    await page.setViewportSize({width:1440,height:900});
    await page.waitForFunction(()=>typeof setWorkspaceView==="function"&&Boolean(window.InterfaceThemes?.themes?.length));
    await page.evaluate(()=>{
      setWorkspaceView("idea",{persist:false});
      state.nodes=[
        {id:"motion-a",type:"system",category:"Анимация",title:"Активная карточка",description:"Проверка выбора и наведения.",details:["Движение короткое","Нет постоянной нагрузки"],x:320,y:190,expanded:true},
        {id:"motion-b",type:"memory",category:"Память",title:"Связанная карточка",description:"Проверка линии и второго состояния.",details:[],x:820,y:250,expanded:false}
      ];
      state.connections=[{id:"motion-edge",from:"motion-a",to:"motion-b",label:"реакция"}];
      selectedNodeId="motion-a";selectedNodeIds=new Set(["motion-a"]);renderNodes();renderConnections();renderInspector();
      document.querySelector(".codex-chat")?.setAttribute("hidden","");
    });
    const samples=[
      ["standard","soft"],["parchment","paper"],["obsidian","neon"],["frost","glass"],["forge","industrial"],
      ["temple","elegant"],["arcade","pop"],["abyss","flow"],["reactor-grid","terminal"],["black-ice","crisp"]
    ];
    const results=[];
    for(let index=0;index<samples.length;index++){
      const [themeId,profile]=samples[index];
      await page.mouse.move(1300,850);
      await page.evaluate(id=>window.InterfaceThemes.apply(id),themeId);
      const item=page.locator(".palette-item").first();
      await item.hover();
      await page.waitForTimeout(280);
      const hover=await item.evaluate(element=>{const style=getComputedStyle(element);return {transform:style.transform,boxShadow:style.boxShadow,filter:style.filter,transitionDuration:style.transitionDuration};});
      const state=await page.evaluate(()=>({profile:document.documentElement.dataset.uiMotion,nodeAnimation:getComputedStyle(document.querySelector(".node.selected")).animationName,nodeIterations:getComputedStyle(document.querySelector(".node.selected")).animationIterationCount}));
      await page.screenshot({path:path.join(output,`${String(index+1).padStart(2,"0")}-${profile}-${themeId}.png`)});
      await page.locator("#openInterfaceSettings").click();
      const modal=page.locator(".interface-settings-card");
      const modalMotion=await modal.evaluate(element=>{const style=getComputedStyle(element);return {name:style.animationName,duration:style.animationDuration,iterations:style.animationIterationCount};});
      await page.locator("#cancelInterfaceSettings").click();
      if(state.profile!==profile)throw new Error(`Theme ${themeId} expected ${profile}, received ${state.profile}.`);
      if(modalMotion.name==="none"||modalMotion.iterations==="infinite"||state.nodeIterations==="infinite")throw new Error(`Unsafe or missing motion in ${themeId}: ${JSON.stringify({modalMotion,state})}`);
      results.push({themeId,profile,hover,modalMotion,state});
    }
    const uniqueHoverStates=new Set(results.map(item=>`${item.hover.transform}|${item.hover.boxShadow}|${item.hover.filter}`));
    if(uniqueHoverStates.size<8)throw new Error(`Motion profiles are not visually distinct enough: ${uniqueHoverStates.size}.`);
    await page.evaluate(()=>{document.documentElement.dataset.uiAnimations="off";window.InterfaceThemes.apply("obsidian");});
    await page.locator(".palette-item").first().hover();
    const disabled=await page.locator(".palette-item").first().evaluate(element=>({transition:getComputedStyle(element).transitionDuration,animation:getComputedStyle(element).animationDuration}));
    if(parseFloat(disabled.transition)>.00001)throw new Error(`Animation switch did not disable transitions: ${JSON.stringify(disabled)}`);
    await page.evaluate(()=>{document.documentElement.dataset.uiAnimations="on";});
    await page.emulateMedia({reducedMotion:"reduce"});
    const reduced=await page.locator(".palette-item").first().evaluate(element=>({transition:getComputedStyle(element).transitionDuration,animation:getComputedStyle(element).animationDuration}));
    if(parseFloat(reduced.transition)>.00001)throw new Error(`Reduced-motion preference was not respected: ${JSON.stringify(reduced)}`);
    if(errors.length)throw new Error(`Renderer errors:\n${errors.join("\n")}`);
    const report={ok:true,profiles:results.length,uniqueHoverStates:uniqueHoverStates.size,disabled,reduced,results,errors};
    await fs.writeFile(path.join(output,"report.json"),JSON.stringify(report,null,2),"utf8");
    process.stdout.write(`${JSON.stringify({ok:true,output,profiles:results.length,uniqueHoverStates:uniqueHoverStates.size},null,2)}\n`);
  }finally{await application.close();}
}

main().catch(error=>{process.stderr.write(`${error.stack||error.message}\n`);process.exitCode=1;});
