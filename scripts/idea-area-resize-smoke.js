const path=require("path");
const fs=require("fs/promises");
const {_electron:electron}=require("playwright-core");

async function dragHandle(page,side,deltaX,deltaY){
  const handle=page.locator(`[data-layout-id="named-area"] [data-layout-handle="${side}"]`);
  const box=await handle.boundingBox();
  if(!box)throw new Error(`Resize handle ${side} is not visible.`);
  const startX=box.x+box.width/2,startY=box.y+box.height/2;
  const hit=await page.evaluate(({x,y})=>{const element=document.elementFromPoint(x,y);return {tag:element?.tagName||"",className:element?.className||"",side:element?.dataset?.layoutHandle||"",layoutId:element?.closest?.("[data-layout-id]")?.dataset?.layoutId||""};},{x:startX,y:startY});
  await page.mouse.move(startX,startY);
  await page.mouse.down();
  await page.mouse.move(startX+deltaX,startY+deltaY,{steps:4});
  await page.mouse.up();
  await page.waitForTimeout(25);
  return hit;
}

async function main(){
  const root=path.resolve(__dirname,".."),stable=process.argv.includes("--stable"),stamp=new Date().toISOString().replace(/[:.]/g,"-");
  const output=path.join(root,"artifacts","screenshots","idea-area-resize",stamp);
  const manifest=stable?JSON.parse(await fs.readFile(path.join(root,"releases","stable-release.json"),"utf8")):null;
  const executablePath=stable?path.join(root,...manifest.executable.split("/")):require("electron");
  await fs.mkdir(output,{recursive:true});
  const env={...process.env,VSC_UI_AUTOMATION:"1"};delete env.ELECTRON_RUN_AS_NODE;
  const application=await electron.launch({executablePath,args:stable?[]:[root],cwd:stable?path.dirname(executablePath):root,env});
  const page=await application.firstWindow(),errors=[];
  page.on("pageerror",error=>errors.push(error.stack||error.message));
  try{
    await page.waitForFunction(()=>typeof renderNodes==="function"&&Boolean(document.getElementById("canvas")));
    await page.waitForTimeout(180);
    await page.evaluate(()=>{
      setWorkspaceView("idea",{persist:false,transition:false});
      state={
        version:1,
        canvas:{width:1800,height:1200,zoom:1,panX:0,panY:0},
        layouts:[
          {id:"named-area",layoutKind:"rounded",title:"Область памяти",description:"",x:120.5,y:192.5,width:360,height:240,color:"#8aa4ff",fillColor:"#24324c",lockElements:false,memberIds:[]},
          {id:"empty-area",layoutKind:"rect",title:"",description:"",x:600.5,y:192.5,width:240,height:192,color:"#72e3a6",fillColor:"#24324c",lockElements:false,memberIds:[]}
        ],
        nodes:[],
        connections:[],
        templates:[]
      };
      selectedLayoutId="named-area";clearSelection();renderNodes();updateTransform();
    });
    const initial=await page.evaluate(()=>{
      const element=document.querySelector('[data-layout-id="named-area"]');
      const title=element.querySelector(".layout-title");
      return {
        area:{...state.layouts.find(item=>item.id==="named-area")},
        handleSides:[...element.querySelectorAll("[data-layout-handle]")].map(item=>item.dataset.layoutHandle).sort(),
        title:{text:title?.textContent||"",visible:Boolean(title&&getComputedStyle(title).display!=="none")},
        emptyTitle:Boolean(document.querySelector('[data-layout-id="empty-area"] .layout-title'))
      };
    });
    const stages=[];
    for(const [side,deltaX,deltaY] of [["w",-48,0],["e",48,0],["n",0,-48],["s",0,48]]){
      const hit=await dragHandle(page,side,deltaX,deltaY);
      stages.push({side,hit,area:await page.evaluate(()=>{const area=state.layouts.find(item=>item.id==="named-area");return {x:area.x,y:area.y,width:area.width,height:area.height};})});
    }
    const after=await page.evaluate(()=>{
      const area=state.layouts.find(item=>item.id==="named-area"),element=document.querySelector('[data-layout-id="named-area"]');
      const handles=[...element.querySelectorAll("[data-layout-handle]")].map(handle=>{
        const rect=handle.getBoundingClientRect();
        return {side:handle.dataset.layoutHandle,width:rect.width,height:rect.height,cursor:getComputedStyle(handle).cursor};
      });
      return {area:{x:area.x,y:area.y,width:area.width,height:area.height},handles};
    });
    const screenshot=path.join(output,"idea-area-handles.png");
    await page.screenshot({path:screenshot,fullPage:false});
    const expected={x:72.5,y:144.5,width:456,height:336};
    const validHandles=after.handles.length===4&&after.handles.every(handle=>["n","s"].includes(handle.side)?handle.width>=after.area.width-2&&handle.height===12:handle.height>=after.area.height-2&&handle.width===12);
    if(JSON.stringify(initial.handleSides)!==JSON.stringify(["e","n","s","w"])||!initial.title.visible||initial.title.text!=="Область памяти"||initial.emptyTitle||JSON.stringify(after.area)!==JSON.stringify(expected)||!validHandles||errors.length){
      throw new Error(`Idea area resize mismatch: ${JSON.stringify({initial,stages,after,expected,validHandles,errors})}`);
    }
    const report={ok:true,target:stable?"stable":"source",releaseId:manifest?.releaseId||null,initial,stages,after,screenshot,errors};
    await fs.writeFile(path.join(output,"report.json"),JSON.stringify(report,null,2),"utf8");
    process.stdout.write(`${JSON.stringify(report,null,2)}\n`);
  }finally{await application.close();}
}
main().catch(error=>{process.stderr.write(`${error.stack||error.message}\n`);process.exitCode=1;});
