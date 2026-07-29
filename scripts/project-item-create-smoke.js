"use strict";

const path=require("path");
const os=require("os");
const fs=require("fs/promises");
const { _electron: electron }=require("playwright-core");

async function exists(target){
  try{await fs.access(target);return true;}catch(error){return false;}
}

async function main(){
  const mark=message=>process.stdout.write(`[project-create] ${message}\n`);
  const appRoot=path.resolve(__dirname,"..");
  const packagedExecutable=process.argv[2]?path.resolve(process.argv[2]):null;
  const projectRoot=await fs.mkdtemp(path.join(os.tmpdir(),"vsc-project-create-"));
  const output=path.join(appRoot,"artifacts","screenshots","project-item-create");
  await fs.mkdir(path.join(projectRoot,"docs"),{recursive:true});
  await fs.writeFile(path.join(projectRoot,"docs","keep.txt"),"do not overwrite\n","utf8");
  await fs.mkdir(output,{recursive:true});
  const env={...process.env,VSC_UI_AUTOMATION:"1"};delete env.ELECTRON_RUN_AS_NODE;
  const app=await electron.launch({
    executablePath:packagedExecutable||require("electron"),
    args:packagedExecutable?[]:[appRoot],
    cwd:appRoot,
    env
  });
  mark("Electron opened");
  const page=await app.firstWindow();
  page.setDefaultTimeout(5000);
  const rendererErrors=[];
  page.on("pageerror",error=>rendererErrors.push(error.stack||error.message));
  page.on("crash",()=>rendererErrors.push("Renderer process crashed."));
  try{
    await page.setViewportSize({width:1440,height:900});
    await page.waitForFunction(()=>Boolean(window.desktopAPI?.tasks?.connectProject&&window.desktopAPI?.codeMap?.createProjectItem));
    await page.evaluate(async root=>{
      const result=await window.desktopAPI.tasks.connectProject(root);
      activeProjectPath=result.projectRoot;
      setWorkspaceView("code");
      await refreshCodeMapStatus();
    },projectRoot);
    mark("Project opened");
    await page.waitForSelector(".code-map-node[data-code-depth='0']",{timeout:120000});
    if(await page.locator("#codeMapPresentationBody").isHidden())await page.locator("#codeMapPresentationToggle").click();
    await page.locator("#codeMapProjectionFolders").click();
    await page.waitForFunction(()=>codeMapProjection==="folders");
    await page.waitForSelector("[data-tree-directory='docs']");

    // Tree toolbar: selected directory receives the new file.
    await page.locator("[data-tree-directory='docs']").click();
    await page.locator("#codeMapCreateFile").click();
    const treeInput=page.locator("[data-project-create-name]");
    await page.screenshot({path:path.join(output,"01-tree-inline-create.png"),fullPage:false});
    await treeInput.fill("from-tree.md");
    await treeInput.press("Enter");
    await page.waitForFunction(async()=>Boolean((await window.desktopAPI.codeMap.projectTree()).entries.find(item=>item.path==="docs/from-tree.md")));
    if(await fs.readFile(path.join(projectRoot,"docs","from-tree.md"),"utf8")!=="")throw new Error("The tree-created file is not empty.");
    mark("Tree file created");

    // A selected file resolves to its parent directory for a new folder.
    await page.locator("#codeMapCreateFolder").click();
    await page.locator("[data-project-create-name]").fill("from-tree-folder");
    await page.locator("[data-project-create-name]").press("Enter");
    await page.waitForFunction(async()=>Boolean((await window.desktopAPI.codeMap.projectTree()).entries.find(item=>item.path==="docs/from-tree-folder")));
    if(!await exists(path.join(projectRoot,"docs","from-tree-folder")))throw new Error("The tree-created folder is missing.");
    mark("Tree folder created");

    // Existing objects must not be overwritten; the inline editor remains open.
    await page.locator("[data-tree-directory='docs']").click();
    await page.locator("#codeMapCreateFile").click();
    await page.locator("[data-project-create-name]").fill("keep.txt");
    await page.locator("[data-project-create-name]").press("Enter");
    await page.waitForFunction(()=>document.getElementById("toast").textContent.includes("уже существует"));
    const conflictMessage=await page.locator("#toast").textContent();
    if(conflictMessage.includes("Error invoking remote method"))throw new Error(`Raw IPC error leaked into the interface: ${conflictMessage}`);
    if(!await page.locator("[data-project-create-name]").count())throw new Error("The editor closed after a name conflict.");
    if(await fs.readFile(path.join(projectRoot,"docs","keep.txt"),"utf8")!=="do not overwrite\n")throw new Error("An existing file was overwritten.");
    await page.locator("[data-project-create-cancel]").click();
    await page.evaluate(()=>document.getElementById("toast").classList.remove("show"));
    mark("Conflict protected");

    // The empty-canvas menu closes on an outside click.
    await page.waitForSelector("[data-tree-directory='docs']");
    await page.evaluate(()=>setCodeMapFolderRoot("docs"));
    await page.waitForSelector("[data-code-node-id='folder-root:docs']");
    mark("Docs folder opened on the canvas");
    const viewport=await page.evaluate(()=>{const box=document.getElementById("viewport").getBoundingClientRect();return {x:box.x,y:box.y,width:box.width,height:box.height};});
    if(!viewport)throw new Error("Code-map viewport is unavailable.");
    const menuPoint={x:viewport.x+viewport.width-260,y:viewport.y+190};
    await page.mouse.click(menuPoint.x,menuPoint.y,{button:"right"});
    await page.waitForSelector("#codeMapCreateMenu:not([hidden])");
    await page.screenshot({path:path.join(output,"02-canvas-context-menu.png"),fullPage:false});
    await page.mouse.click(viewport.x+viewport.width-40,viewport.y+viewport.height-60);
    await page.waitForFunction(()=>document.getElementById("codeMapCreateMenu").hidden);
    await page.mouse.click(menuPoint.x,menuPoint.y,{button:"right"});
    await page.waitForSelector("#codeMapCreateMenu:not([hidden])");
    await page.keyboard.press("Escape");
    await page.waitForFunction(()=>document.getElementById("codeMapCreateMenu").hidden);
    mark("Menu dismissal checked");

    // The same menu uses the current canvas directory.
    await page.mouse.click(menuPoint.x,menuPoint.y,{button:"right"});
    await page.locator("#codeMapCreateMenu [data-project-create-kind='folder']").click();
    await page.screenshot({path:path.join(output,"03-canvas-create-popover.png"),fullPage:false});
    await page.locator("#codeMapCreateName").fill("canvas-folder");
    await page.locator("#codeMapCreateName").press("Enter");
    await page.waitForFunction(async()=>Boolean((await window.desktopAPI.codeMap.projectTree()).entries.find(item=>item.path==="docs/canvas-folder")));
    await page.waitForSelector("[data-code-node-id='folder:docs/canvas-folder']");
    mark("Canvas folder created");

    // Right-clicking a folder capsule creates inside that capsule.
    await page.locator("[data-code-node-id='folder:docs/canvas-folder']").click({button:"right"});
    await page.locator("#codeMapCreateMenu [data-project-create-kind='file']").click();
    await page.locator("#codeMapCreateName").fill("inside.txt");
    await page.locator("#codeMapCreateName").press("Enter");
    await page.waitForFunction(async()=>Boolean((await window.desktopAPI.codeMap.projectTree()).entries.find(item=>item.path==="docs/canvas-folder/inside.txt")));
    if(!await exists(path.join(projectRoot,"docs","canvas-folder","inside.txt")))throw new Error("The canvas-created nested file is missing.");
    mark("Nested canvas file created");

    await page.screenshot({path:path.join(output,"project-create-controls.png"),fullPage:false});
    if(rendererErrors.length)throw new Error(`Renderer errors:\n${rendererErrors.join("\n")}`);
    const tree=await page.evaluate(()=>window.desktopAPI.codeMap.projectTree());
    const created=tree.entries.filter(item=>item.path.startsWith("docs/")).map(item=>({path:item.path,type:item.type}));
    process.stdout.write(JSON.stringify({ok:true,projectRoot,created,conflictProtected:true,menuDismissed:true,rendererErrors,output},null,2)+"\n");
  }finally{
    await app.close();
    await fs.rm(projectRoot,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
}

main().catch(error=>{process.stderr.write(`${error.stack||error.message}\n`);process.exitCode=1;});
