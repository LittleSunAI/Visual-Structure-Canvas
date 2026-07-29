const path=require("path");
const fs=require("fs/promises");
const {_electron:electron}=require("playwright-core");

async function snapshot(page){
  return page.evaluate(()=>{
    const rect=selector=>{
      const element=document.querySelector(selector),box=element.getBoundingClientRect();
      return {left:box.left,right:box.right,top:box.top,bottom:box.bottom,width:box.width,height:box.height};
    };
    const toolbar=rect(".toolbar"),left=rect(".toolbar-left"),view=rect(".workspace-view-switch"),right=rect(".toolbar-right");
    const overlaps=(a,b)=>a.left<b.right-1&&a.right>b.left+1&&a.top<b.bottom-1&&a.bottom>b.top+1;
    return {
      viewport:{width:window.innerWidth,height:window.innerHeight,documentWidth:document.documentElement.scrollWidth},
      display:getComputedStyle(document.querySelector(".toolbar")).display,
      toolbar,left,view,right,
      viewCenter:(view.left+view.right)/2,
      toolbarCenter:(toolbar.left+toolbar.right)/2,
      centerOffset:Math.abs((view.left+view.right-toolbar.left-toolbar.right)/2),
      sameRowWithLeft:Math.abs(view.top-left.top)<=2,
      gapAfterLeft:view.left-left.right,
      overlapLeft:overlaps(left,view),
      overlapRight:overlaps(view,right)
    };
  });
}

async function main(){
  const root=path.resolve(__dirname,".."),stable=process.argv.includes("--stable"),stamp=new Date().toISOString().replace(/[:.]/g,"-");
  const output=path.join(root,"artifacts","toolbar-view-switch",stamp);
  const manifest=stable?JSON.parse(await fs.readFile(path.join(root,"releases","stable-release.json"),"utf8")):null;
  const executablePath=stable?path.join(root,...manifest.executable.split("/")):require("electron");
  await fs.mkdir(output,{recursive:true});
  const env={...process.env,VSC_UI_AUTOMATION:"1"};delete env.ELECTRON_RUN_AS_NODE;
  const application=await electron.launch({executablePath,args:stable?[]:[root],cwd:stable?path.dirname(executablePath):root,env});
  const page=await application.firstWindow(),errors=[];
  page.on("pageerror",error=>errors.push(error.stack||error.message));
  try{
    await page.waitForSelector(".toolbar-left");
    await page.setViewportSize({width:1900,height:800});
    await page.waitForTimeout(100);
    const wide=await snapshot(page);
    await page.screenshot({path:path.join(output,"01-wide-centered.png")});

    await page.setViewportSize({width:1400,height:800});
    await page.waitForTimeout(100);
    const narrow=await snapshot(page);
    await page.screenshot({path:path.join(output,"02-narrow-adjacent.png")});

    await page.setViewportSize({width:1050,height:800});
    await page.waitForTimeout(100);
    const compact=await snapshot(page);
    await page.screenshot({path:path.join(output,"03-compact-wrapped.png")});

    if(wide.display!=="grid"||wide.centerOffset>1||wide.overlapLeft||wide.overlapRight)throw new Error(`Wide toolbar is not centered: ${JSON.stringify(wide)}`);
    if(narrow.display!=="flex"||!narrow.sameRowWithLeft||narrow.gapAfterLeft<3||narrow.gapAfterLeft>8||narrow.overlapLeft||narrow.overlapRight)throw new Error(`Narrow toolbar switch is not adjacent to left actions: ${JSON.stringify(narrow)}`);
    if(compact.viewport.documentWidth>compact.viewport.width||compact.view.left<0||compact.view.right>compact.viewport.width||compact.overlapLeft||compact.overlapRight)throw new Error(`Compact toolbar overflows: ${JSON.stringify(compact)}`);
    if(errors.length)throw new Error(`Renderer errors:\n${errors.join("\n")}`);
    const report={ok:true,target:stable?"stable":"source",releaseId:manifest?.releaseId||null,wide,narrow,compact,output,errors};
    await fs.writeFile(path.join(output,"report.json"),JSON.stringify(report,null,2),"utf8");
    process.stdout.write(`${JSON.stringify(report,null,2)}\n`);
  }finally{await application.close();}
}
main().catch(error=>{process.stderr.write(`${error.stack||error.message}\n`);process.exitCode=1;});
