const path=require("path");
const fs=require("fs/promises");
const {_electron:electron}=require("playwright-core");

async function main(){
  const root=path.resolve(__dirname,".."),stamp=new Date().toISOString().replace(/[:.]/g,"-"),output=path.join(root,"artifacts","screenshots","idea-layout",stamp);
  const stableMode=process.argv.includes("--stable"),manifestPath=path.join(root,"releases","stable-release.json");
  const manifest=stableMode?JSON.parse(await fs.readFile(manifestPath,"utf8")):null;
  const executablePath=stableMode?path.join(root,...manifest.executable.split("/")):require("electron");
  await fs.mkdir(output,{recursive:true});
  const env={...process.env,VSC_UI_AUTOMATION:"1"};delete env.ELECTRON_RUN_AS_NODE;
  const application=await electron.launch({executablePath,args:stableMode?[]:[root],cwd:stableMode?path.dirname(executablePath):root,env});
  const page=await application.firstWindow(),errors=[];page.on("pageerror",error=>errors.push(error.stack||error.message));
  try{
    await page.waitForFunction(()=>Boolean(window.IdeaLayout?.arrangeIdeaCapsules)&&Boolean(document.getElementById("ideaAutoLayout")));
    await page.waitForTimeout(140);
    const initial=await page.evaluate(()=>{
      setWorkspaceView("idea");
      state={
        version:1,canvas:{width:2800,height:1800,zoom:.83,panX:-145,panY:76},layouts:[{id:"locked-area",layoutKind:"section",title:"Зафиксировано",x:2020,y:80,width:520,height:260,lockElements:true,memberIds:["locked"]}],
        nodes:[
          {id:"root",title:"Главная идея",category:"Тест",type:"core",x:760,y:560,expanded:true},
          {id:"side",title:"Боковая ветвь",category:"Тест",type:"system",x:1180,y:120,expanded:false},
          {id:"child-right",title:"Правая дочерняя",category:"Тест",type:"micro",x:980,y:920,expanded:false},
          {id:"child-left",title:"Левая дочерняя",category:"Тест",type:"micro",x:300,y:180,expanded:false},
          {id:"side-child",title:"Продолжение боковой",category:"Тест",type:"memory",x:1440,y:900,expanded:false},
          {id:"free-first",title:"Свободная первая",category:"Тест",type:"signal",x:1540,y:120,expanded:false},
          {id:"free-second",title:"Свободная вторая",category:"Тест",type:"signal",x:1540,y:126,expanded:false},
          {id:"locked",title:"Зафиксированная",category:"Тест",type:"system",x:2100,y:140,expanded:false}
        ],
        connections:[
          {id:"side-link",from:"root",fromPort:"right",to:"side",toPort:"left"},
          {id:"left-link",from:"root",fromPort:"bottom",to:"child-left",toPort:"top"},
          {id:"right-link",from:"root",fromPort:"bottom",to:"child-right",toPort:"top"},
          {id:"side-child-link",from:"side",fromPort:"bottom",to:"side-child",toPort:"top"}
        ],templates:[]
      };
      clearSelection();renderNodes();
      return {
        camera:{...state.canvas},
        positions:Object.fromEntries(state.nodes.map(node=>[node.id,{x:node.x,y:node.y,expanded:node.expanded}])),
        button:{text:ideaAutoLayout.textContent.trim(),title:ideaAutoLayout.title,visible:getComputedStyle(ideaAutoLayout).display!=="none"}
      };
    });
    await page.locator("#ideaAutoLayout").click();
    await page.waitForFunction(()=>document.getElementById("toast")?.textContent?.includes("наложен"));
    const after=await page.evaluate(()=>{
      const byId=new Map(state.nodes.map(node=>[node.id,node])),rects=state.nodes.map(node=>{const element=document.querySelector(`.node[data-id="${CSS.escape(node.id)}"]`);return {id:node.id,left:node.x,top:node.y,right:node.x+element.offsetWidth,bottom:node.y+element.offsetHeight};});
      const overlaps=[];
      for(let left=0;left<rects.length;left++)for(let right=left+1;right<rects.length;right++){const a=rects[left],b=rects[right];if(a.left<b.right&&a.right>b.left&&a.top<b.bottom&&a.bottom>b.top)overlaps.push([a.id,b.id]);}
      return {
        camera:{zoom:state.canvas.zoom,panX:state.canvas.panX,panY:state.canvas.panY},
        positions:Object.fromEntries(state.nodes.map(node=>[node.id,{x:node.x,y:node.y}])),
        exportedPositions:Object.fromEntries(JSON.parse(exportState()).nodes.map(node=>[node.id,{x:node.x,y:node.y}])),
        expandedPreserved:byId.get("root").expanded===true,
        lockedMoved:byId.get("locked").x!==2100||byId.get("locked").y!==140,
        overlaps,toast:document.getElementById("toast")?.textContent||""
      };
    });
    await page.locator("#ideaAutoLayout").click();
    const second=await page.evaluate(()=>Object.fromEntries(state.nodes.map(node=>[node.id,{x:node.x,y:node.y}])));
    const screenshot=path.join(output,"idea-auto-layout.png");await page.screenshot({path:screenshot,fullPage:false});
    const hiddenInCode=await page.evaluate(()=>{setWorkspaceView("code",{persist:false,transition:false});const hidden=getComputedStyle(document.querySelector(".idea-layout-actions")).display==="none";setWorkspaceView("ideas",{persist:false,transition:false});return hidden;});
    const changed=Object.keys(after.positions).filter(id=>after.positions[id].x!==initial.positions[id].x||after.positions[id].y!==initial.positions[id].y);
    if(!initial.button.visible||!initial.button.text.includes("Убрать наложения")||!initial.button.title.includes("не меняя"))throw new Error(`Layout button is invalid: ${JSON.stringify(initial.button)}`);
    if(
      JSON.stringify(initial.camera)!==JSON.stringify({...initial.camera,...after.camera})
      ||JSON.stringify(changed)!==JSON.stringify(["free-second"])
      ||!after.expandedPreserved
      ||after.lockedMoved
      ||after.overlaps.length
      ||JSON.stringify(after.positions)!==JSON.stringify(after.exportedPositions)
      ||JSON.stringify(after.positions)!==JSON.stringify(second)
      ||!hiddenInCode
      ||errors.length
    )throw new Error(`Idea layout mismatch: ${JSON.stringify({initial,after,second,changed,hiddenInCode,errors})}`);
    const report={ok:true,target:stableMode?"stable":"source",releaseId:manifest?.releaseId||null,initial,after,idempotent:true,hiddenInCode,screenshot,errors};await fs.writeFile(path.join(output,"report.json"),JSON.stringify(report,null,2),"utf8");process.stdout.write(`${JSON.stringify(report,null,2)}\n`);
  }finally{await application.close();}
}
main().catch(error=>{process.stderr.write(`${error.stack||error.message}\n`);process.exitCode=1;});
