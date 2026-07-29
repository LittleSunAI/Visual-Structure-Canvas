"use strict";

const path=require("path");
const fs=require("fs/promises");
const { _electron:electron }=require("playwright-core");

async function main(){
  const step=message=>process.stdout.write(`[idea-code-transition] ${message}\n`);
  const applicationRoot=path.resolve(__dirname,"..");
  const packagedExecutable=process.argv[2]?path.resolve(process.argv[2]):null;
  const runRoot=path.join(applicationRoot,"artifacts","idea-code-transition-smoke");
  const projectRoot=path.join(runRoot,"project");
  const screenshotPath=path.join(runRoot,"code-map-after-idea-import.png");
  await fs.mkdir(projectRoot,{recursive:true});
  await fs.writeFile(path.join(projectRoot,"math.js"),[
    "export function add(left, right) {",
    "  return left + right;",
    "}",
    "",
    "export function multiply(left, right) {",
    "  return left * right;",
    "}",
    ""
  ].join("\n"),"utf8");

  const importedIdea={
    version:1,
    canvas:{width:1800,height:1100,zoom:1,panX:0,panY:0},
    nodes:[{
      id:"transition-capsule",
      title:"Импортированная идея",
      category:"Проверка",
      type:"core",
      description:"Эта капсула должна сохраниться в открытом проекте при переходе к карте кода.",
      x:240,
      y:180,
      width:260,
      height:140,
      details:[],
      attachments:[]
    }],
    layouts:[],
    connections:[]
  };

  const environment={...process.env,VSC_UI_AUTOMATION:"1"};
  delete environment.ELECTRON_RUN_AS_NODE;
  const application=await electron.launch({
    executablePath:packagedExecutable||require("electron"),
    args:packagedExecutable?[]:[applicationRoot],
    cwd:applicationRoot,
    env:environment
  });
  const page=await application.firstWindow();
  const rendererErrors=[];
  page.on("pageerror",error=>{
    const text=error.stack||error.message;
    rendererErrors.push(text);
    process.stderr.write(`[renderer-error] ${text}\n`);
  });

  try{
    step("Electron opened");
    await page.setViewportSize({width:1440,height:900});
    await page.waitForFunction(()=>Boolean(window.desktopAPI?.codeMap));
    // The development profile remembers the user's real last project. Isolate
    // this smoke scenario before reloading so its automatic restoration cannot
    // race with the deliberately opened test project.
    await page.evaluate(()=>{
      localStorage.removeItem("companion_architecture_last_project_path_v1");
      localStorage.setItem("companion_architecture_workspace_view_v1","ideas");
    });
    await page.reload();
    await page.waitForFunction(()=>Boolean(window.desktopAPI?.codeMap));
    step("Test profile isolated");
    await page.evaluate(async selectedProject=>{await openProject(selectedProject);},projectRoot);
    await page.waitForFunction(selectedProject=>activeProjectPath===selectedProject,projectRoot);
    step("Project opened");
    await page.locator("#ideaMapView").click();

    await page.locator("#importJson").setInputFiles({
      name:"imported-idea.json",
      mimeType:"application/json",
      buffer:Buffer.from(JSON.stringify(importedIdea),"utf8")
    });
    await page.waitForFunction(()=>state.nodes.some(node=>node.id==="transition-capsule"));
    step("Idea JSON imported");

    const afterImport=await page.evaluate(()=>({
      projectPath:activeProjectPath,
      workspaceView,
      ideaNodes:state.nodes.map(node=>node.id)
    }));
    if(afterImport.projectPath!==projectRoot)throw new Error(`Import detached the open project: ${afterImport.projectPath||"<empty>"}`);

    // Средняя кнопка имеет приоритет над всей карточкой, включая порт связи.
    // Проверяем настоящим указателем, что меняется камера, а не сама идея.
    await page.waitForSelector('[data-id="transition-capsule"]');
    const ideaCard=page.locator('[data-id="transition-capsule"]');
    const middlePan=async target=>{
      const box=await target.boundingBox();if(!box)throw new Error("Idea-card middle-pan target is not visible.");
      const before=await page.evaluate(()=>({panX:state.canvas.panX,panY:state.canvas.panY,node:{...state.nodes.find(node=>node.id==="transition-capsule")},connectionDrag:Boolean(connectionDrag)}));
      await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
      await page.mouse.down({button:"middle"});
      const active=await page.evaluate(()=>({pan:Boolean(panDrag),cursor:viewport.classList.contains("camera-panning"),connectionDrag:Boolean(connectionDrag)}));
      await page.mouse.move(box.x+box.width/2+42,box.y+box.height/2+24,{steps:4});
      await page.mouse.up({button:"middle"});
      const after=await page.evaluate(()=>({panX:state.canvas.panX,panY:state.canvas.panY,node:{...state.nodes.find(node=>node.id==="transition-capsule")},pan:Boolean(panDrag),cursor:viewport.classList.contains("camera-panning"),connectionDrag:Boolean(connectionDrag)}));
      return {before,active,after};
    };
    const cardPan=await middlePan(ideaCard.locator(".node-title"));
    const buttonPan=await middlePan(ideaCard.locator(".node-actions button").first());
    const portPan=await middlePan(ideaCard.locator(".port").first());
    for(const [target,result] of Object.entries({card:cardPan,button:buttonPan,port:portPan})){
      const moved=result.after.panX!==result.before.panX&&result.after.panY!==result.before.panY;
      const nodeStayed=result.after.node.x===result.before.node.x&&result.after.node.y===result.before.node.y;
      if(!moved||!nodeStayed||!result.active.pan||!result.active.cursor||result.active.connectionDrag||result.after.pan||result.after.cursor||result.after.connectionDrag)throw new Error(`Middle-button camera pan failed over idea ${target}: ${JSON.stringify(result)}`);
    }
    step("Middle-button camera pan verified over idea card and port");

    await page.locator("#codeMapView").click();
    try{
      await page.waitForFunction(()=>workspaceView==="code"&&Boolean(codeMapDocument?.files?.length),null,{timeout:30000});
    }catch(error){
      const diagnostic=await page.evaluate(async()=>({
        workspaceView,
        activeProjectPath,
        sidebarStatus:codeMapSidebarStatus?.textContent||"",
        sidebarMetrics:codeMapSidebarMetrics?.textContent||"",
        rescanHidden:codeMapCanvasRescan?.hidden,
        documentFiles:codeMapDocument?.files?.length||0,
        operationId:codeMapOperationId,
        refreshToken:codeMapRefreshToken,
        serviceStatus:await window.desktopAPI.codeMap.status().catch(serviceError=>({error:serviceError.message}))
      }));
      throw new Error(`Code map did not load: ${JSON.stringify(diagnostic)}\n${error.message}`);
    }
    await page.waitForSelector("#codeMapCanvasRescan:not([hidden])",{timeout:120000});
    await page.waitForSelector(".code-map-node",{timeout:120000});
    step("First code map rendered");

    const firstCodeState=await page.evaluate(()=>({
      projectPath:activeProjectPath,
      workspaceView,
      codeFiles:codeMapDocument?.files?.length||0,
      codeNodes:document.querySelectorAll(".code-map-node").length,
      ideaDomNodes:document.querySelectorAll(".node:not(.code-map-node),.layout-item").length,
      rescanVisible:!codeMapCanvasRescan.hidden,
      projection:codeMapProjectionControl.value,
      folderControlsVisible:[codeMapFolderDisplayLabel,codeMapFolderGroupingLabel,codeMapFolderColumnsLabel].some(item=>!item.hidden)
    }));
    if(firstCodeState.projectPath!==projectRoot)throw new Error("Code map opened without the retained project.");
    if(!firstCodeState.codeFiles||!firstCodeState.codeNodes||firstCodeState.ideaDomNodes)throw new Error(`Code view was not cleanly recreated: ${JSON.stringify(firstCodeState)}`);
    if(!firstCodeState.rescanVisible)throw new Error("The scan/update control is not available after the code map loads.");

    await page.screenshot({path:screenshotPath,fullPage:false});
    await page.locator("#ideaMapView").click();
    await page.waitForFunction(()=>workspaceView==="ideas"&&Boolean(document.querySelector('[data-id="transition-capsule"]')));
    step("Idea map restored");
    await page.locator("#codeMapView").click();
    await page.waitForFunction(()=>workspaceView==="code"&&Boolean(codeMapDocument?.files?.length)&&Boolean(document.querySelector(".code-map-node")),null,{timeout:120000});
    step("Second code map rendered");

    const secondCodeState=await page.evaluate(()=>({
      projectPath:activeProjectPath,
      codeNodes:document.querySelectorAll(".code-map-node").length,
      ideaDomNodes:document.querySelectorAll(".node:not(.code-map-node),.layout-item").length,
      rescanVisible:!codeMapCanvasRescan.hidden
    }));
    const savedIdea=JSON.parse(await fs.readFile(path.join(projectRoot,"capsules","project.json"),"utf8"));
    if(!savedIdea.nodes?.some(node=>node.id==="transition-capsule"))throw new Error("Imported idea JSON was not saved into the open project before switching.");
    if(secondCodeState.projectPath!==projectRoot||!secondCodeState.codeNodes||secondCodeState.ideaDomNodes||!secondCodeState.rescanVisible){
      throw new Error(`The repeated idea/code transition is unstable: ${JSON.stringify(secondCodeState)}`);
    }
    if(rendererErrors.length)throw new Error(`Renderer errors:\n${rendererErrors.join("\n\n")}`);

    const report={
      verdict:"PASSED",
      projectRoot,
      importedIdeaSaved:true,
      middlePan:{card:cardPan,button:buttonPan,port:portPan},
      afterImport,
      firstCodeState,
      secondCodeState,
      screenshotPath,
      rendererErrors
    };
    await fs.writeFile(path.join(runRoot,"report.json"),JSON.stringify(report,null,2),"utf8");
    process.stdout.write(`${JSON.stringify(report,null,2)}\n`);
  }finally{
    await application.close();
  }
}

main().catch(error=>{
  process.stderr.write(`${error.stack||error.message}\n`);
  process.exitCode=1;
});
