"use strict";

// Real renderer smoke test for the folder projection.  It opens a temporary
// user project through the same bridge as the desktop UI and clicks capsules
// on the central canvas; no renderer internals are used to open files.
const path=require("path");
const os=require("os");
const fs=require("fs/promises");
const { _electron: electron }=require("playwright-core");

async function createFixture(){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"vsc-folder-projection-"));
  await fs.mkdir(path.join(root,"src"),{recursive:true});
  await fs.mkdir(path.join(root,"docs"),{recursive:true});
  await fs.mkdir(path.join(root,"assets"),{recursive:true});
  for(const directory of ["config","guides","media","scripts","samples","tests","tools"]){
    await fs.mkdir(path.join(root,directory),{recursive:true});
    await fs.writeFile(path.join(root,directory,"readme.txt"),`${directory} fixture\n`,`utf8`);
  }
  await fs.writeFile(path.join(root,"src","calculator.mjs"),"export function add(left,right){ return left + right; }\nexport function multiply(left,right){ return left * right; }\n","utf8");
  await fs.writeFile(path.join(root,"docs","guide.md"),"# Руководство\n\nОткрыто из центральной капсулы.\n","utf8");
  await fs.writeFile(path.join(root,"docs","notes.txt"),"Текстовый документ.\n","utf8");
  await fs.writeFile(path.join(root,"assets","pixel.png"),Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL8JwAAAABJRU5ErkJggg==","base64"));
  await fs.writeFile(path.join(root,"samples","move-me.txt"),"Move between folder areas.\n","utf8");
  for(let index=0;index<12;index++)await fs.writeFile(path.join(root,"docs",`note-${index}.md`),`# Note ${index}\n`,`utf8`);
  return root;
}

async function main(){
  const appRoot=path.resolve(__dirname,"..");
  const projectOverride=process.env.VSC_PROJECT_ROOT||"";
  const fixture=projectOverride||await createFixture();
  const output=path.join(appRoot,"artifacts","screenshots","folder-projection");
  await fs.mkdir(output,{recursive:true});
  const env={...process.env,VSC_UI_AUTOMATION:"1"};delete env.ELECTRON_RUN_AS_NODE;
  const app=await electron.launch({executablePath:require("electron"),args:[appRoot],cwd:appRoot,env});
  const page=await app.firstWindow();
  const errors=[];page.on("pageerror",error=>errors.push(error.stack||error.message));
  const dragPointer=async(sourceLocator,target,{beforeDrop=null,steps=12}={})=>{
    await sourceLocator.scrollIntoViewIfNeeded();
    const sourceBox=await sourceLocator.boundingBox();
    const targetPoint=target&&typeof target.x==="number"?target:null;
    const targetBox=targetPoint?null:await target.boundingBox();
    if(!sourceBox||(!targetPoint&&!targetBox))throw new Error("Could not resolve pointer-drag coordinates.");
    const start={x:sourceBox.x+sourceBox.width/2,y:sourceBox.y+sourceBox.height/2};
    const finish=targetPoint||{x:targetBox.x+targetBox.width/2,y:targetBox.y+targetBox.height/2};
    await page.mouse.move(start.x,start.y);
    await page.mouse.down();
    await page.mouse.move(start.x+10,start.y,{steps:2});
    await page.mouse.move(finish.x,finish.y,{steps});
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const state=beforeDrop?await beforeDrop({start,finish}):null;
    await page.mouse.up();
    return {start,finish,state};
  };
  try{
    const viewportWidth=Number(process.env.VSC_VIEWPORT_WIDTH)||1440;
    await page.setViewportSize({width:viewportWidth,height:900});
    await page.waitForFunction(()=>Boolean(window.desktopAPI?.tasks?.connectProject));
    await page.evaluate(async projectRoot=>{
      const result=await window.desktopAPI.tasks.connectProject(projectRoot);
      activeProjectPath=result.projectRoot;
      setWorkspaceView("code");
      await refreshCodeMapStatus();
    },fixture);
    if(projectOverride){
      await page.waitForFunction(()=>Boolean(codeMapProjectTree?.entries?.some(item=>item.path==="tests/AiGameCompanion.ProcessWaiter/artifacts")),{timeout:30000});
      const projectState=await page.evaluate(()=>{
        codeMapProjection="folders";codeMapProjectionControl.value="folders";codeMapFolderProjection.rootMode="project";codeMapFolderProjection.rootPath="";codeMapFolderProjection.needsFit=true;renderCodeMapCanvas();
        const projectEntries=codeMapFolderEntries("").map(item=>({id:item.id,kind:item.kind,name:item.name}));
        return {root:codeMapFolderProjection.rootPath,entries:projectEntries};
      });
      await page.waitForTimeout(150);
      await page.screenshot({path:path.join(output,"06-real-project-root.png"),fullPage:false});
      const selectedFolder=await page.evaluate(()=>{
        codeMapFolderProjection.rootMode="folder";codeMapFolderProjection.rootPath="tests/AiGameCompanion.ProcessWaiter";codeMapFolderProjection.needsFit=true;renderCodeMapCanvas();
        const directory=codeMapFolderDirectory(codeMapFolderProjection.rootPath);
        return {root:codeMapFolderProjection.rootPath,entries:codeMapFolderEntries(codeMapFolderProjection.rootPath).map(item=>({id:item.id,kind:item.kind,name:item.name})),directory:{folders:[...(directory?.directories?.keys()||[])],files:(directory?.files||[]).map(item=>item.name)}};
      });
      const state={project:projectState,selectedFolder};
      if(state.project.root!==""||!state.project.entries.some(item=>item.kind==="folder"&&item.name==="tests"))throw new Error(`Project folder mode did not start at the project root: ${JSON.stringify(state.project)}`);
      if(!state.selectedFolder.entries.some(item=>item.name==="artifacts")||!state.selectedFolder.entries.some(item=>item.name==="Program.cs"))throw new Error(`Selected folder did not include both folders and files: ${JSON.stringify(state.selectedFolder)}`);
      await page.waitForTimeout(150);
      await page.screenshot({path:path.join(output,"07-real-project-folder-root.png"),fullPage:false});
      process.stdout.write(JSON.stringify({ok:true,project:projectOverride,state,output},null,2)+"\n");
      return;
    }
    if(viewportWidth<900){
      await page.evaluate(async()=>{
        await openCodeMapFile("src/calculator.mjs");
        codeMapEditorConflict.hidden=false;
      });
      await page.waitForSelector("#codeMapEditorWorkspace:not([hidden])");
      const header=await page.locator(".code-map-editor-head").boundingBox();
      const actionBoxes=await page.locator(".code-map-editor-head button").evaluateAll(items=>items.map(item=>{const box=item.getBoundingClientRect();return {left:box.left,right:box.right,top:box.top,bottom:box.bottom};}));
      if(!header||actionBoxes.some(box=>box.left<header.left||box.right>header.right||box.top<header.top||box.bottom>header.bottom))throw new Error("Editor actions overflow the header at narrow width.");
      await page.screenshot({path:path.join(output,"05-code-editor-narrow.png"),fullPage:false});
      if(errors.length)throw new Error(`Renderer errors:\n${errors.join("\n")}`);
      process.stdout.write(JSON.stringify({ok:true,fixture,viewportWidth,editor:"narrow header fits actions",output},null,2)+"\n");
      return;
    }
    await page.waitForSelector(".code-map-node[data-code-depth='0']",{timeout:120000});
    if(await page.locator("#codeMapPresentationBody").isHidden())await page.locator("#codeMapPresentationToggle").click();
    await page.locator("#codeMapProjectionFolders").click();
    await page.waitForFunction(()=>codeMapProjection==="folders");
    const projectionControls=await page.evaluate(()=>({
      foldersPressed:document.getElementById("codeMapProjectionFolders").getAttribute("aria-pressed"),
      codePressed:document.getElementById("codeMapProjectionCode").getAttribute("aria-pressed"),
      folderFields:[codeMapFolderDisplayLabel,codeMapFolderGroupingLabel,codeMapFolderColumnsLabel].every(item=>!item.hidden),
      semanticFields:[codeMapCodeViewLabel,codeMapSignificanceLabel,codeMapCallDirectionLabel,codeMapDependencyScopeLabel,codeMapColorModeLabel].every(item=>item.hidden),
      deadRelations:Boolean(document.getElementById("codeMapRelationsSection"))
    }));
    if(projectionControls.foldersPressed!=="true"||projectionControls.codePressed!=="false"||!projectionControls.folderFields||!projectionControls.semanticFields||projectionControls.deadRelations)throw new Error(`Folder/code switch or compact controls mismatch: ${JSON.stringify(projectionControls)}`);
    const tabGeometry=await page.locator(".code-map-right-tabs button:not([hidden])").evaluateAll(items=>items.map(item=>{
      const box=item.getBoundingClientRect();
      return {id:item.id,left:box.left,top:box.top,width:box.width,height:box.height};
    }));
    if(tabGeometry.length!==3)throw new Error(`Right navigation did not expose exactly three tabs: ${JSON.stringify(tabGeometry)}`);
    if(tabGeometry.some(item=>Math.abs(item.width-tabGeometry[0].width)>.5||Math.abs(item.height-tabGeometry[0].height)>.5||Math.abs(item.top-tabGeometry[0].top)>.5))throw new Error(`Right navigation tabs do not share one geometry: ${JSON.stringify(tabGeometry)}`);
    await page.locator("#codeMapTabDetails").hover();
    const tabHoverState=await page.locator("#codeMapTabDetails").evaluate(item=>{
      const style=getComputedStyle(item);
      return {cursor:style.cursor,background:style.backgroundColor,border:style.borderColor,color:style.color};
    });
    if(tabHoverState.cursor!=="pointer"||tabHoverState.background==="rgba(0, 0, 0, 0)")throw new Error(`Right navigation hover is not visible across the button: ${JSON.stringify(tabHoverState)}`);
    const toastHitState=await page.evaluate(()=>{
      toast("Проверка уведомления поверх навигации");
      const button=document.getElementById("codeMapTabDetails"),box=button.getBoundingClientRect();
      const hit=document.elementFromPoint(box.left+box.width/2,box.bottom-2);
      return {toastPointerEvents:getComputedStyle(document.getElementById("toast")).pointerEvents,hitTab:hit?.closest("[data-code-map-tab]")?.id||null};
    });
    if(toastHitState.toastPointerEvents!=="none"||toastHitState.hitTab!=="codeMapTabDetails")throw new Error(`Toast still blocks the lower part of right navigation: ${JSON.stringify(toastHitState)}`);
    await page.screenshot({path:path.join(output,"00-right-tabs-hover.png"),fullPage:false});
    await page.locator("#codeMapTabDetails").click();
    const detailsTabState=await page.evaluate(()=>({
      selected:document.getElementById("codeMapTabDetails").getAttribute("aria-selected"),
      projectHidden:document.querySelector('[data-code-map-pane="project"]').hidden,
      detailsHidden:document.querySelector('[data-code-map-pane="details"]').hidden
    }));
    if(detailsTabState.selected!=="true"||!detailsTabState.projectHidden||detailsTabState.detailsHidden)throw new Error(`Details tab did not activate its pane: ${JSON.stringify(detailsTabState)}`);
    await page.locator("#codeMapTabDetails").focus();
    await page.keyboard.press("ArrowRight");
    const keyboardTabState=await page.evaluate(()=>({
      selected:document.getElementById("codeMapTabRelations").getAttribute("aria-selected"),
      focused:document.activeElement?.id
    }));
    if(keyboardTabState.selected!=="true"||keyboardTabState.focused!=="codeMapTabRelations")throw new Error(`Right navigation keyboard movement failed: ${JSON.stringify(keyboardTabState)}`);
    await page.locator("#codeMapTabProject").click();
    await page.waitForSelector("#codeMapFolderBreadcrumbs:not([hidden])");
    await page.waitForSelector("[data-code-map-folder-area]");
    await page.waitForSelector("[data-code-node-id='folder:docs']");
    // Both presentation choices are user settings, not two different maps.
    // Check them on a directory with twelve Markdown files: "Авто" must make
    // one compact group, while "Не группировать" must expose every file.
    await page.evaluate(()=>{
      codeMapFolderProjection.rootMode="folder";
      codeMapFolderProjection.rootPath="docs";
      codeMapFolderProjection.grouping="auto";
      codeMapFolderProjection.needsFit=true;
      renderCodeMapCanvas();
    });
    await page.waitForSelector("[data-code-node-id='folder-group:docs:document']");
    const automaticGrouping=await page.evaluate(()=>({
      setting:codeMapFolderProjection.grouping,
      groups:[...document.querySelectorAll(".code-map-folder-node.folder-group")].map(item=>item.dataset.codeNodeId),
      files:[...document.querySelectorAll(".code-map-folder-node")].map(item=>item.dataset.codeNodeId).filter(id=>id.startsWith("folder-file:"))
    }));
    if(automaticGrouping.setting!=="auto"||!automaticGrouping.groups.includes("folder-group:docs:document"))throw new Error(`Automatic file grouping was not rendered: ${JSON.stringify(automaticGrouping)}`);
    await page.selectOption("#codeMapFolderGrouping","none");
    await page.waitForFunction(()=>codeMapFolderProjection.grouping==="none"&&document.querySelectorAll(".code-map-folder-node.folder-group").length===0);
    const flatGrouping=await page.evaluate(()=>({
      setting:codeMapFolderProjection.grouping,
      groups:document.querySelectorAll(".code-map-folder-node.folder-group").length,
      files:[...document.querySelectorAll(".code-map-folder-node")].filter(item=>item.dataset.codeNodeId.startsWith("folder-file:")).length
    }));
    if(flatGrouping.setting!=="none"||flatGrouping.groups!==0||flatGrouping.files<14)throw new Error(`Ungrouped files were not rendered individually: ${JSON.stringify(flatGrouping)}`);
    await page.selectOption("#codeMapFolderGrouping","auto");
    await page.waitForSelector("[data-code-node-id='folder-group:docs:document']");
    await page.evaluate(()=>{
      codeMapFolderProjection.rootMode="project";
      codeMapFolderProjection.rootPath="";
      codeMapFolderProjection.needsFit=true;
      renderCodeMapCanvas();
    });
    await page.waitForSelector("[data-code-node-id='folder:docs']");
    const folderCard=page.locator("[data-code-node-id='folder:docs']"),folderCardBox=await folderCard.boundingBox();
    if(!folderCardBox)throw new Error("Folder card is not visible for middle-button panning.");
    const panBefore=await page.evaluate(()=>({x:state.canvas.panX,y:state.canvas.panY}));
    await page.mouse.move(folderCardBox.x+folderCardBox.width/2,folderCardBox.y+folderCardBox.height/2);await page.mouse.down({button:"middle"});await page.mouse.move(folderCardBox.x+folderCardBox.width/2+48,folderCardBox.y+folderCardBox.height/2+26,{steps:4});await page.mouse.up({button:"middle"});
    const panAfter=await page.evaluate(()=>({x:state.canvas.panX,y:state.canvas.panY}));
    if(panAfter.x===panBefore.x||panAfter.y===panBefore.y)throw new Error(`Middle-button panning did not start over a folder card: ${JSON.stringify({panBefore,panAfter})}`);
    const movedFolderCardBox=await folderCard.boundingBox();
    if(!movedFolderCardBox)throw new Error("Folder card disappeared after middle-button panning.");
    await page.mouse.move(movedFolderCardBox.x+movedFolderCardBox.width/2,movedFolderCardBox.y+movedFolderCardBox.height/2);await page.mouse.down({button:"middle"});await page.mouse.move(movedFolderCardBox.x+movedFolderCardBox.width/2-48,movedFolderCardBox.y+movedFolderCardBox.height/2-26,{steps:4});await page.mouse.up({button:"middle"});
    await page.locator("[data-code-node-id='folder:docs']").click();
    const canvasToTreeSelection=await page.evaluate(()=>({path:codeMapFolderProjection.selectedPath,treeSelected:document.querySelector("[data-tree-directory='docs']")?.classList.contains("selected")}));
    if(canvasToTreeSelection.path!=="docs"||!canvasToTreeSelection.treeSelected)throw new Error(`Central folder selection was not reflected in the project tree: ${JSON.stringify(canvasToTreeSelection)}`);
    await page.locator("#codeMapTabDetails").click();
    const folderDetails=await page.evaluate(()=>{
      const pane=document.querySelector('[data-code-map-pane="details"]');
      return {
        title:pane.querySelector(".code-map-entity-identity h3")?.textContent,
        badge:pane.querySelector(".code-map-entity-badge")?.textContent,
        description:pane.querySelector(".code-map-entity-description")?.textContent,
        stats:[...pane.querySelectorAll(".code-map-stat-card")].map(item=>({value:item.querySelector("strong")?.textContent,label:item.querySelector("small")?.textContent})),
        technical:Boolean(pane.querySelector(".code-map-entity-technical")),
        actions:pane.querySelectorAll(".code-map-entity-actions button").length,
        fits:pane.scrollWidth<=pane.clientWidth+1
      };
    });
    if(folderDetails.title!=="docs"||folderDetails.badge!=="Папка"||!folderDetails.description||folderDetails.stats.length!==6||!folderDetails.stats.some(item=>item.label==="Общий размер"&&!item.value.startsWith("0 "))||!folderDetails.technical||folderDetails.actions!==2||!folderDetails.fits)throw new Error(`Folder details are not compact and complete: ${JSON.stringify(folderDetails)}`);
    await page.screenshot({path:path.join(output,"01a-folder-details.png"),fullPage:false});
    await page.locator("#codeMapTabProject").click();
    await page.locator("[data-tree-directory='src']").click();
    const treeToCanvasSelection=await page.evaluate(()=>({path:codeMapFolderProjection.selectedPath,treeSelected:document.querySelector("[data-tree-directory='src']")?.classList.contains("selected"),canvasSelected:document.querySelector("[data-code-node-id='folder:src']")?.classList.contains("selected")}));
    if(treeToCanvasSelection.path!=="src"||!treeToCanvasSelection.treeSelected||!treeToCanvasSelection.canvasSelected)throw new Error(`Project tree selection was not reflected on the central map: ${JSON.stringify(treeToCanvasSelection)}`);
    const containerBefore=await page.evaluate(()=>({...codeMapFolderProjection.containers[codeMapFolderProjection.rootPath||"project"]}));
    const bottomHandle=page.locator(".code-map-folder-area-resize.resize-bottom");
    const bottomBox=await bottomHandle.boundingBox();
    if(!bottomBox)throw new Error("Bottom folder container resize handle is not visible.");
    await page.mouse.move(bottomBox.x+bottomBox.width/2,bottomBox.y+bottomBox.height/2);await page.mouse.down();const bottomStarted=await page.evaluate(()=>codeMapFolderAreaDrag?.kind||null);await page.mouse.move(bottomBox.x+bottomBox.width/2,bottomBox.y+bottomBox.height/2+96,{steps:6});await page.mouse.up();
    const afterBottomResize=await page.evaluate(()=>({...codeMapFolderProjection.containers[codeMapFolderProjection.rootPath||"project"]}));
    await page.evaluate(()=>{state.canvas.panY-=120;renderCodeMapCanvas();});
    const resizeHandle=page.locator(".code-map-folder-area-resize.resize-corner");
    const resizeBox=await resizeHandle.boundingBox();
    if(!resizeBox)throw new Error("Folder container resize handle is not visible.");
    await page.mouse.move(resizeBox.x+resizeBox.width/2,resizeBox.y+resizeBox.height/2);await page.mouse.down();
    const resizeStarted=await page.evaluate(()=>codeMapFolderAreaDrag?.kind||null);
    await page.mouse.move(resizeBox.x+resizeBox.width/2+130,resizeBox.y+resizeBox.height/2+64,{steps:5});await page.mouse.up();
    const afterCornerResize=await page.evaluate(()=>({...codeMapFolderProjection.containers[codeMapFolderProjection.rootPath||"project"]}));
    const leftHandle=page.locator(".code-map-folder-area-resize.resize-left");
    const leftBox=await leftHandle.boundingBox();
    if(!leftBox)throw new Error("Left folder container resize handle is not visible.");
    await page.mouse.move(leftBox.x+leftBox.width/2,leftBox.y+leftBox.height/2);await page.mouse.down();await page.mouse.move(leftBox.x+leftBox.width/2-64,leftBox.y+leftBox.height/2,{steps:4});await page.mouse.up();
    const afterLeftResize=await page.evaluate(()=>({...codeMapFolderProjection.containers[codeMapFolderProjection.rootPath||"project"]}));
    const rightHandle=page.locator(".code-map-folder-area-resize.resize-right");
    const rightBox=await rightHandle.boundingBox();
    if(!rightBox)throw new Error("Right folder container resize handle is not visible.");
    await page.mouse.move(rightBox.x+rightBox.width/2,rightBox.y+rightBox.height/2);await page.mouse.down();const rightStarted=await page.evaluate(()=>codeMapFolderAreaDrag?.kind||null);await page.mouse.move(rightBox.x+rightBox.width/2+64,rightBox.y+rightBox.height/2,{steps:4});await page.mouse.up();
    const afterRightResize=await page.evaluate(()=>({...codeMapFolderProjection.containers[codeMapFolderProjection.rootPath||"project"]}));
    await page.evaluate(()=>{
      const container=codeMapFolderProjection.containers[codeMapFolderProjection.rootPath||"project"];
      state.canvas.panY=viewport.clientHeight*.3-container.y*state.canvas.zoom;
      renderCodeMapCanvas();
    });
    const topHandle=page.locator(".code-map-folder-area-resize.resize-top");
    const topBox=await topHandle.boundingBox();
    if(!topBox)throw new Error("Top folder container resize handle is not visible.");
    await page.mouse.move(topBox.x+topBox.width/2,topBox.y+topBox.height/2);await page.mouse.down();const topStarted=await page.evaluate(()=>codeMapFolderAreaDrag?.kind||null);await page.mouse.move(topBox.x+topBox.width/2,topBox.y+topBox.height/2-44,{steps:4});await page.mouse.up();
    const afterTopResize=await page.evaluate(()=>({...codeMapFolderProjection.containers[codeMapFolderProjection.rootPath||"project"]}));
    const areaHead=page.locator("[data-code-map-folder-area] .code-map-folder-area-head");
    const headBox=await areaHead.boundingBox();
    if(!headBox)throw new Error("Folder container header is not visible.");
    await page.mouse.move(headBox.x+headBox.width/2,headBox.y+headBox.height/2);await page.mouse.down();await page.mouse.move(headBox.x+headBox.width/2+72,headBox.y+headBox.height/2+38,{steps:5});await page.mouse.up();
    const containerState=await page.evaluate(()=>{
      const container=codeMapFolderProjection.containers[codeMapFolderProjection.rootPath||"project"],items=[...codeMapFolderItems.values()];
      return {container,inside:items.every(item=>item.x>=container.x-1&&item.y>=container.y+34&&item.x+236<=container.x+container.width+1&&item.y+150<=container.y+container.height+1)};
    });
    if(containerState.container.x===containerBefore.x||containerState.container.y===containerBefore.y||bottomStarted!=="resize-bottom"||afterBottomResize.height<=containerBefore.height||afterCornerResize.width<=containerBefore.width||afterLeftResize.x>=afterCornerResize.x||afterLeftResize.width<=afterCornerResize.width||rightStarted!=="resize-right"||afterRightResize.width<=afterLeftResize.width||topStarted!=="resize-top"||afterTopResize.y>=afterRightResize.y||afterTopResize.height<=afterRightResize.height||!containerState.inside)throw new Error(`Folder container did not move, resize, and retain cards: ${JSON.stringify({containerBefore,bottomBox,bottomStarted,afterBottomResize,resizeBox,resizeStarted,afterCornerResize,afterLeftResize,rightBox,rightStarted,afterRightResize,topBox,topStarted,afterTopResize,containerState})}`);
    const automaticRows=await page.evaluate(()=>[...document.querySelectorAll(".code-map-folder-node[data-code-depth='1']")].map(item=>Number.parseFloat(item.style.top)).filter(Number.isFinite));
    if(automaticRows.length>4&&new Set(automaticRows).size<2)throw new Error("Automatic folder layout kept a large level on one row.");
    await page.screenshot({path:path.join(output,"01-folder-root.png"),fullPage:false});

    // Правое дерево следует той же логике, что и центральные капсулы:
    // двойной щелчок открывает папку на полотне, но один щелчок по стрелке
    // лишь раскрывает навигационную ветку.
    const treeToggleVisual=await page.locator("[data-tree-directory='docs'] .tree-toggle").evaluate(toggle=>{
      const style=getComputedStyle(toggle),row=toggle.closest("[data-tree-directory]");
      return {width:style.width,height:style.height,radius:style.borderRadius,border:style.borderStyle,background:style.backgroundColor,shadow:style.boxShadow,transform:style.transform,title:toggle.title,expanded:row?.getAttribute("aria-expanded")};
    });
    if(treeToggleVisual.width!=="18px"||treeToggleVisual.height!=="18px"||treeToggleVisual.radius!=="50%"||treeToggleVisual.border==="none"||!treeToggleVisual.title)throw new Error(`Project tree toggle is not a visible circular control: ${JSON.stringify(treeToggleVisual)}`);
    await page.locator("[data-tree-directory='docs'] .tree-toggle").hover();
    await page.waitForTimeout(180);
    const treeToggleHover=await page.locator("[data-tree-directory='docs'] .tree-toggle").evaluate(toggle=>{
      const style=getComputedStyle(toggle);return {background:style.backgroundColor,shadow:style.boxShadow,transform:style.transform};
    });
    if(treeToggleHover.background===treeToggleVisual.background||treeToggleHover.shadow===treeToggleVisual.shadow||treeToggleHover.transform==="none")throw new Error(`Project tree toggle has no distinct hover feedback: ${JSON.stringify({treeToggleVisual,treeToggleHover})}`);
    await page.screenshot({path:path.join(output,"00-project-tree-toggle-hover.png"),fullPage:false});
    const dragBeforeToggle=await page.evaluate(()=>Boolean(codeMapPointerDrag));
    await page.locator("[data-tree-directory='docs'] .tree-toggle").dispatchEvent("pointerdown",{button:0,pointerId:71,clientX:1,clientY:1});
    const dragAfterToggle=await page.evaluate(()=>Boolean(codeMapPointerDrag));
    if(dragBeforeToggle||dragAfterToggle)throw new Error("Pressing a project-tree toggle unexpectedly started drag-and-drop.");
    await page.locator("[data-tree-directory='docs']").dblclick();
    await page.waitForFunction(()=>codeMapFolderProjection.rootPath==="docs");
    const docsTreeRow=page.locator("[data-tree-directory='docs']");
    if(await docsTreeRow.getAttribute("aria-expanded")!=="true")await docsTreeRow.locator(".tree-glyph").click();
    await page.waitForSelector("[data-tree-file='docs/guide.md']");
    await page.locator("[data-tree-file='docs/guide.md']").click();
    await page.locator("#codeMapTabDetails").click();
    const fileDetails=await page.evaluate(()=>{
      const pane=document.querySelector('[data-code-map-pane="details"]');
      return {
        title:pane.querySelector(".code-map-entity-identity h3")?.textContent,
        badge:pane.querySelector(".code-map-entity-badge")?.textContent,
        description:pane.querySelector(".code-map-entity-description")?.textContent,
        stats:[...pane.querySelectorAll(".code-map-stat-card")].map(item=>({value:item.querySelector("strong")?.textContent,label:item.querySelector("small")?.textContent})),
        technical:Boolean(pane.querySelector(".code-map-entity-technical")),
        actions:pane.querySelectorAll(".code-map-entity-actions button").length,
        fits:pane.scrollWidth<=pane.clientWidth+1
      };
    });
    if(fileDetails.title!=="guide.md"||fileDetails.badge!=="Документ"||!fileDetails.description||fileDetails.stats.length!==6||!fileDetails.stats.some(item=>item.label==="Размер"&&!item.value.startsWith("0 "))||!fileDetails.technical||fileDetails.actions<1||!fileDetails.fits)throw new Error(`File details are not compact and complete: ${JSON.stringify(fileDetails)}`);
    await page.screenshot({path:path.join(output,"02a-file-details.png"),fullPage:false});
    await page.locator("#codeMapTabProject").click();
    await page.locator("[data-tree-file='docs/guide.md']").dblclick();
    await page.waitForSelector("#filePreviewOverlay:not([hidden])");
    const treePreview=await page.evaluate(()=>({title:filePreviewTitle.textContent,kind:filePreviewCurrent?.kind,markdown:filePreviewCurrent?.markdown}));
    if(treePreview.kind!=="text"||!treePreview.markdown||!treePreview.title.includes("guide.md"))throw new Error("Right tree double-click did not open Markdown in the central viewer.");
    await page.locator("#filePreviewClose").click();

    // Файл переносится только в папку. Сброс на другой файл ничего не меняет,
    // а допустимая папка получает отдельную подсветку и полосу назначения.
    await page.evaluate(()=>{codeMapExplorerExpanded.add("docs");codeMapExplorerExpanded.add("assets");renderCodeMapFileTree();});
    await page.waitForSelector("[data-tree-file='docs/notes.txt']");
    await page.waitForSelector("[data-tree-file='docs/guide.md']");
    await page.waitForSelector("[data-tree-directory='assets']");
    await page.evaluate(()=>{
      const tree=codeMapFileTree,source=document.querySelector("[data-tree-file='docs/notes.txt']"),target=document.querySelector("[data-tree-directory='assets']");
      if(!tree||!source||!target)return;
      const treeBox=tree.getBoundingClientRect(),sourceBox=source.getBoundingClientRect(),targetBox=target.getBoundingClientRect();
      const sourceTop=sourceBox.top-treeBox.top+tree.scrollTop,targetTop=targetBox.top-treeBox.top+tree.scrollTop;
      tree.scrollTop=Math.max(0,(sourceTop+targetTop)/2-tree.clientHeight/2);
    });
    await dragPointer(page.locator("[data-tree-file='docs/notes.txt']"),page.locator("[data-tree-file='docs/guide.md']"));
    const invalidDropTree=await page.evaluate(()=>window.desktopAPI.codeMap.projectTree());
    if(!invalidDropTree.entries.some(item=>item.path==="docs/notes.txt")||invalidDropTree.entries.some(item=>item.path==="assets/notes.txt"))throw new Error("Dropping a file on another file unexpectedly moved it.");
    const fileTreeDrag=await dragPointer(page.locator("[data-tree-file='docs/notes.txt']"),page.locator("[data-tree-directory='assets']"),{beforeDrop:async()=>{
      const state=await page.evaluate(()=>{
        const destination=document.querySelector("[data-tree-directory='assets']"),stripe=getComputedStyle(destination,"::after");
        return {highlighted:destination.classList.contains("file-drop-target"),stripeHeight:stripe.height,stripeColor:stripe.backgroundColor};
      });
      await page.screenshot({path:path.join(output,"01b-file-drag-target.png"),fullPage:false});
      return state;
    }});
    const dragTargetState=fileTreeDrag.state;
    if(!dragTargetState.highlighted||dragTargetState.stripeHeight!=="3px"||dragTargetState.stripeColor==="rgba(0, 0, 0, 0)")throw new Error(`Destination folder did not show its insertion stripe: ${JSON.stringify(dragTargetState)}`);
    await page.waitForSelector("[data-tree-file='assets/notes.txt']");
    await page.waitForFunction(()=>!document.querySelector("[data-tree-file='docs/notes.txt']"));
    const movedTree=await page.evaluate(()=>window.desktopAPI.codeMap.projectTree());
    const movedContent=await fs.readFile(path.join(fixture,"assets","notes.txt"),"utf8");
    if(!movedTree.entries.some(item=>item.path==="assets/notes.txt")||movedTree.entries.some(item=>item.path==="docs/notes.txt")||movedContent!=="Текстовый документ.\n")throw new Error("Valid folder drop did not physically move the file.");
    const fileMove={invalidDropPreserved:true,target:dragTargetState,movedTo:"assets/notes.txt"};

    await page.locator("#codeMapFolderBreadcrumbs [data-folder-path='']").click();
    await page.waitForSelector("[data-code-node-id='folder:docs']");

    await page.selectOption("#codeMapFolderColumns","4");
    await page.waitForTimeout(100);
    const fixedColumns=await page.evaluate(()=>{
      const container=codeMapFolderProjection.containers[codeMapFolderProjection.rootPath||"project"],items=[...codeMapFolderItems.values()],children=items.filter(item=>item.kind!=="root");
      const effectiveColumns=Math.min(4,children.length||1),rowCount=Math.max(1,Math.ceil(children.length/effectiveColumns));
      const rows=new Map();
      for(const item of children){if(!rows.has(item.y))rows.set(item.y,[]);rows.get(item.y).push(item.x);}
      return {
        columns:codeMapFolderProjection.columns,
        containerColumns:container.columns,
        columnCount:Math.max(0,...[...rows.values()].map(row=>row.length)),
        rowCount:rows.size,
        expectedRows:rowCount,
        width:container.width,
        expectedWidth:Math.max(520,44+effectiveColumns*236+Math.max(0,effectiveColumns-1)*18),
        height:container.height,
        expectedHeight:Math.max(310,218+rowCount*140+Math.max(0,rowCount-1)*18+22),
        resizeHandlesVisible:[...document.querySelectorAll(".code-map-folder-area-resize")].some(handle=>getComputedStyle(handle).display!=="none"),
        inside:items.every(item=>item.x>=container.x-1&&item.y>=container.y+34&&item.x+236<=container.x+container.width+1&&item.y+150<=container.y+container.height+1)
      };
    });
    if(fixedColumns.columns!=="4"||fixedColumns.containerColumns!=="4"||fixedColumns.columnCount!==4||fixedColumns.rowCount!==fixedColumns.expectedRows||fixedColumns.width!==fixedColumns.expectedWidth||fixedColumns.height!==fixedColumns.expectedHeight||fixedColumns.resizeHandlesVisible||!fixedColumns.inside)throw new Error(`Fixed-column folder layout was not applied: ${JSON.stringify(fixedColumns)}`);
    const rootContainerBeforeNavigation=await page.evaluate(()=>({...codeMapFolderProjection.containers.project}));
    await page.screenshot({path:path.join(output,"01a-folder-four-columns.png"),fullPage:false});

    await page.locator("[data-code-node-id='folder:docs']").dblclick();
    await page.waitForTimeout(250);
    const clickedFolderState=await page.evaluate(()=>({root:codeMapFolderProjection.rootPath,nodes:[...document.querySelectorAll(".code-map-folder-node")].map(item=>item.dataset.codeNodeId)}));
    if(clickedFolderState.root!=="docs")throw new Error(`Folder capsule double-click did not change rootPath: ${JSON.stringify(clickedFolderState)}`);
    const documentGroup=page.locator("[data-code-node-id='folder-group:docs:document']");
    if(await documentGroup.count())await documentGroup.locator("[data-folder-action='group']").click({force:true});
    await page.waitForSelector("[data-code-node-id='folder-file:docs/guide.md']");
    const folderState=await page.evaluate(()=>({root:codeMapFolderProjection.rootPath,breadcrumbs:[...document.querySelectorAll("#codeMapFolderBreadcrumbs [data-folder-path]")].map(item=>item.dataset.folderPath)}));
    if(folderState.root!=="docs"||!folderState.breadcrumbs.includes("docs"))throw new Error("Folder capsule double-click did not synchronise the root path and breadcrumbs.");
    await page.screenshot({path:path.join(output,"02-docs-folder.png"),fullPage:false});

    await page.locator("[data-code-node-id='folder-file:docs/guide.md']").dblclick();
    await page.waitForSelector("#filePreviewOverlay:not([hidden])");
    const preview=await page.evaluate(()=>({title:filePreviewTitle.textContent,kind:filePreviewCurrent?.kind,markdown:filePreviewCurrent?.markdown}));
    if(preview.kind!=="text"||!preview.markdown||!preview.title.includes("guide.md"))throw new Error("Markdown document did not open through the shared previewer.");
    await page.screenshot({path:path.join(output,"03-markdown-preview.png"),fullPage:false});
    await page.locator("#filePreviewClose").click();

    await page.locator("#codeMapFolderBreadcrumbs [data-folder-path='']").click();
    await page.waitForSelector("[data-code-node-id='folder:src']");
    const rootContainerAfterNavigation=await page.evaluate(()=>({...codeMapFolderProjection.containers.project}));
    if(rootContainerAfterNavigation.width!==rootContainerBeforeNavigation.width||rootContainerAfterNavigation.height!==rootContainerBeforeNavigation.height||rootContainerAfterNavigation.columns!==rootContainerBeforeNavigation.columns)throw new Error(`Root folder container size was not restored: ${JSON.stringify({rootContainerBeforeNavigation,rootContainerAfterNavigation})}`);

    const areaDropPoints=await page.evaluate(()=>{
      const main=codeMapFolderAreaContexts().find(area=>area.id==="main").container,rect=viewport.getBoundingClientRect();
      state.canvas.zoom=.35;state.canvas.panX=40-main.x*state.canvas.zoom;state.canvas.panY=70-main.y*state.canvas.zoom;updateTransform();
      return {
        guides:{x:rect.left+rect.width*.76,y:rect.top+155},
        samples:{x:rect.left+rect.width*.76,y:rect.top+390}
      };
    });
    const guidesDrag=await dragPointer(page.locator("[data-code-map-folder-area-id='main'][data-logical-node-id='folder:guides']"),areaDropPoints.guides,{beforeDrop:async()=>page.evaluate(()=>({highlighted:viewport.classList.contains("folder-area-create-target"),preview:Boolean(codeMapFolderDropPreview&&!codeMapFolderDropPreview.hidden)}))});
    await page.waitForFunction(()=>codeMapFolderProjection.areas.some(area=>area.path==="guides"));
    const samplesDrag=await dragPointer(page.locator("[data-code-map-folder-area-id='main'][data-logical-node-id='folder:samples']"),areaDropPoints.samples,{beforeDrop:async()=>{
      const before=await page.evaluate(()=>{
        const rect=codeMapFolderDropPreview?.getBoundingClientRect();
        return rect?{left:rect.left,top:rect.top,width:rect.width,height:rect.height,lastX:codeMapPointerDrag?.lastClientX,lastY:codeMapPointerDrag?.lastClientY}:null;
      });
      await page.waitForTimeout(350);
      const after=await page.evaluate(()=>{
        const rect=codeMapFolderDropPreview?.getBoundingClientRect();
        return rect?{left:rect.left,top:rect.top,width:rect.width,height:rect.height,lastX:codeMapPointerDrag?.lastClientX,lastY:codeMapPointerDrag?.lastClientY}:null;
      });
      const highlighted=await page.evaluate(()=>viewport.classList.contains("folder-area-create-target"));
      return {highlighted,preview:Boolean(before&&after),stationary:JSON.stringify(before)===JSON.stringify(after),before,after};
    }});
    await page.waitForFunction(()=>codeMapFolderProjection.areas.some(area=>area.path==="samples"));
    const createdAreas=await page.evaluate(()=>{
      const guidesArea=codeMapFolderProjection.areas.find(area=>area.path==="guides"),samplesArea=codeMapFolderProjection.areas.find(area=>area.path==="samples");
      codeMapFolderProjection.needsFit=true;renderCodeMapCanvas();
      return {guidesId:guidesArea?.id,samplesId:samplesArea?.id,areas:codeMapFolderProjection.areas.map(area=>({id:area.id,path:area.path,width:area.width,height:area.height}))};
    });
    createdAreas.guidesDrag=guidesDrag.state;createdAreas.samplesDrag=samplesDrag.state;
    if(!createdAreas.guidesDrag?.highlighted||!createdAreas.guidesDrag.preview||!createdAreas.samplesDrag?.highlighted||!createdAreas.samplesDrag.preview||!createdAreas.samplesDrag.stationary||!createdAreas.guidesId||!createdAreas.samplesId||createdAreas.areas.length!==2)throw new Error(`Pointer folder drops did not create two stable independent areas: ${JSON.stringify(createdAreas)}`);
    await page.waitForSelector(`[data-code-map-folder-area="${createdAreas.guidesId}"]`);
    await page.waitForSelector(`[data-code-map-folder-area="${createdAreas.samplesId}"]`);
    const centeredMainArea=await page.evaluate(()=>{
      const viewportRect=viewport.getBoundingClientRect(),mainRect=document.querySelector("[data-code-map-folder-area='main']").getBoundingClientRect();
      return {
        horizontalOffset:Math.abs((mainRect.left+mainRect.width/2)-(viewportRect.left+viewportRect.width/2)),
        verticalOffset:Math.abs((mainRect.top+mainRect.height/2)-(viewportRect.top+viewportRect.height*.35)),
        visible:mainRect.right>viewportRect.left&&mainRect.left<viewportRect.right&&mainRect.bottom>viewportRect.top&&mainRect.top<viewportRect.bottom,
        ideaConnections:connectionsSvg.querySelectorAll(".connection-path:not(.temp),.connection-hit").length,
        ideaConnectionsHidden:connectionsSvg.hidden
      };
    });
    if(centeredMainArea.horizontalOffset>3||centeredMainArea.verticalOffset>3||!centeredMainArea.visible||centeredMainArea.ideaConnections!==0||!centeredMainArea.ideaConnectionsHidden)throw new Error(`Main folder area was not centered cleanly: ${JSON.stringify(centeredMainArea)}`);
    await page.evaluate(guidesId=>{
      const contexts=codeMapFolderAreaContexts().filter(area=>area.id==="main"||area.id===guidesId),padding=50;
      const minX=Math.min(...contexts.map(area=>area.container.x))-padding,maxX=Math.max(...contexts.map(area=>area.container.x+area.container.width))+padding;
      const minY=Math.min(...contexts.map(area=>area.container.y))-padding,maxY=Math.max(...contexts.map(area=>area.container.y+area.container.height))+padding;
      const width=Math.max(1,maxX-minX),height=Math.max(1,maxY-minY),zoom=Math.max(.3,Math.min(1,Math.min(viewport.clientWidth/width,viewport.clientHeight/height)));
      state.canvas.zoom=zoom;state.canvas.panX=-minX*zoom+(viewport.clientWidth-width*zoom)/2;state.canvas.panY=-minY*zoom+(viewport.clientHeight-height*zoom)/2;updateTransform();
    },createdAreas.guidesId);
    const focusBefore=await page.evaluate(()=>({
      camera:{zoom:state.canvas.zoom,panX:state.canvas.panX,panY:state.canvas.panY},
      areas:codeMapFolderAreaContexts().map(area=>({id:area.id,x:area.container.x,y:area.container.y,width:area.container.width,height:area.container.height}))
    }));
    await page.locator("#fitView").click();
    const mainAreaFocus=await page.evaluate(before=>{
      const viewportRect=viewport.getBoundingClientRect(),mainRect=document.querySelector("[data-code-map-folder-area='main']").getBoundingClientRect();
      const areas=codeMapFolderAreaContexts().map(area=>({id:area.id,x:area.container.x,y:area.container.y,width:area.container.width,height:area.container.height}));
      return {
        horizontalOffset:Math.abs((mainRect.left+mainRect.width/2)-(viewportRect.left+viewportRect.width/2)),
        verticalOffset:Math.abs((mainRect.top+mainRect.height/2)-(viewportRect.top+viewportRect.height/2)),
        fullyVisible:mainRect.left>=viewportRect.left&&mainRect.right<=viewportRect.right&&mainRect.top>=viewportRect.top&&mainRect.bottom<=viewportRect.bottom,
        cameraMoved:Math.abs(state.canvas.panX-before.camera.panX)>1||Math.abs(state.canvas.panY-before.camera.panY)>1||Math.abs(state.canvas.zoom-before.camera.zoom)>.001,
        geometryPreserved:JSON.stringify(areas)===JSON.stringify(before.areas)
      };
    },focusBefore);
    if(mainAreaFocus.horizontalOffset>3||mainAreaFocus.verticalOffset>3||!mainAreaFocus.fullyVisible||!mainAreaFocus.cameraMoved||!mainAreaFocus.geometryPreserved)throw new Error(`The full-canvas button did not focus the camera on the unchanged main area: ${JSON.stringify(mainAreaFocus)}`);
    const mainCreateFile=page.locator('[data-code-map-folder-area="main"] [data-folder-area-create="file"]');
    const areaActionVisual=await page.locator('[data-code-map-folder-area="main"] [data-folder-area-create]').evaluateAll(items=>items.map(item=>{
      const style=getComputedStyle(item);
      return {kind:item.dataset.folderAreaCreate,title:item.title,background:style.backgroundColor,border:style.borderColor};
    }));
    if(areaActionVisual.length!==2||!areaActionVisual.some(item=>item.kind==="file"&&item.title.startsWith("Новый файл —"))||!areaActionVisual.some(item=>item.kind==="folder"&&item.title.startsWith("Новая папка —"))||areaActionVisual.some(item=>item.background==="rgba(0, 0, 0, 0)"||item.border==="rgba(0, 0, 0, 0)"))throw new Error(`Area creation buttons are not visibly labelled at rest: ${JSON.stringify(areaActionVisual)}`);
    await mainCreateFile.click();
    const mainCreateTarget=await page.evaluate(()=>({
      kind:codeMapCreatePopover.dataset.kind,
      parentPath:codeMapCreatePopover.dataset.parentPath,
      visible:!codeMapCreatePopover.hidden
    }));
    if(!mainCreateTarget.visible||mainCreateTarget.kind!=="file"||mainCreateTarget.parentPath!=="")throw new Error(`Main-area file creation opened for the wrong folder: ${JSON.stringify(mainCreateTarget)}`);
    await page.locator("#codeMapCreateName").fill("created-from-main-area.txt");
    await page.locator('#codeMapCreatePopover button[type="submit"]').click();
    await page.waitForFunction(()=>codeMapProjectTree?.entries?.some(item=>item.path==="created-from-main-area.txt"));
    if(await fs.readFile(path.join(fixture,"created-from-main-area.txt"),"utf8")!=="")throw new Error("Main-area file creation did not create an empty file in the project root.");
    const secondaryCreateFolder=page.locator(`[data-code-map-folder-area="${createdAreas.guidesId}"] [data-folder-area-create="folder"]`);
    await secondaryCreateFolder.click();
    const secondaryCreateTarget=await page.evaluate(()=>({
      kind:codeMapCreatePopover.dataset.kind,
      parentPath:codeMapCreatePopover.dataset.parentPath,
      visible:!codeMapCreatePopover.hidden
    }));
    if(!secondaryCreateTarget.visible||secondaryCreateTarget.kind!=="folder"||secondaryCreateTarget.parentPath!=="guides")throw new Error(`Secondary-area folder creation opened for the wrong folder: ${JSON.stringify(secondaryCreateTarget)}`);
    await page.locator("#codeMapCreateName").fill("created-inside-area");
    await page.locator('#codeMapCreatePopover button[type="submit"]').click();
    await page.waitForFunction(()=>codeMapProjectTree?.entries?.some(item=>item.path==="guides/created-inside-area"));
    const createdAreaFolder=await fs.stat(path.join(fixture,"guides","created-inside-area"));
    if(!createdAreaFolder.isDirectory())throw new Error("Secondary-area folder creation did not create a directory inside that area's folder.");
    const areaCreation={mainFile:"created-from-main-area.txt",secondaryFolder:"guides/created-inside-area"};
    await page.locator(`[data-code-map-folder-area-id="${createdAreas.guidesId}"][data-code-kind="root"]`).click();
    const guideRightHandle=page.locator(`[data-folder-area-handle="${createdAreas.guidesId}"].resize-right`);
    const guideRightBox=await guideRightHandle.boundingBox();
    if(!guideRightBox)throw new Error("Secondary folder area resize handle is not visible.");
    const guideWidthBefore=await page.evaluate(id=>codeMapFolderProjection.areas.find(area=>area.id===id).width,createdAreas.guidesId);
    await page.mouse.move(guideRightBox.x+guideRightBox.width/2,guideRightBox.y+guideRightBox.height/2);await page.mouse.down();await page.mouse.move(guideRightBox.x+guideRightBox.width/2+88,guideRightBox.y+guideRightBox.height/2,{steps:5});await page.mouse.up();
    const guideWidthAfter=await page.evaluate(id=>codeMapFolderProjection.areas.find(area=>area.id===id).width,createdAreas.guidesId);
    if(guideWidthAfter<=guideWidthBefore)throw new Error(`Secondary folder area did not resize: ${JSON.stringify({guideWidthBefore,guideWidthAfter})}`);

    await page.evaluate(({guidesId,samplesId})=>{
      const contexts=codeMapFolderAreaContexts().filter(area=>area.id===guidesId||area.id===samplesId),padding=50;
      const minX=Math.min(...contexts.map(area=>area.container.x))-padding,maxX=Math.max(...contexts.map(area=>area.container.x+area.container.width))+padding;
      const minY=Math.min(...contexts.map(area=>area.container.y))-padding,maxY=Math.max(...contexts.map(area=>area.container.y+area.container.height))+padding;
      const width=maxX-minX,height=maxY-minY,zoom=Math.max(.28,Math.min(.75,Math.min(viewport.clientWidth/width,viewport.clientHeight/height)));
      state.canvas.zoom=zoom;state.canvas.panX=-minX*zoom+(viewport.clientWidth-width*zoom)/2;state.canvas.panY=-minY*zoom+(viewport.clientHeight-height*zoom)/2;updateTransform();
    },{guidesId:createdAreas.guidesId,samplesId:createdAreas.samplesId});
    const fileAreaDrag=await dragPointer(page.locator(`[data-code-map-folder-area-id="${createdAreas.samplesId}"][data-logical-node-id="folder-file:samples/move-me.txt"]`),page.locator(`[data-code-map-folder-area="${createdAreas.guidesId}"] .code-map-folder-area-head`),{beforeDrop:async()=>page.evaluate(id=>({highlighted:document.querySelector(`[data-code-map-folder-area="${id}"]`).classList.contains("folder-item-drop-target")}),createdAreas.guidesId)});
    const moveBetweenAreas=fileAreaDrag.state;
    if(!moveBetweenAreas.highlighted)throw new Error("Target area was not highlighted for a physical file move.");
    await page.waitForFunction(()=>codeMapProjectTree?.entries?.some(item=>item.path==="guides/move-me.txt")&&!codeMapProjectTree.entries.some(item=>item.path==="samples/move-me.txt"));
    if(await fs.readFile(path.join(fixture,"guides","move-me.txt"),"utf8")!=="Move between folder areas.\n")throw new Error("File contents changed during an area-to-area move.");

    await page.evaluate(guidesId=>{
      const contexts=codeMapFolderAreaContexts().filter(area=>area.id==="main"||area.id===guidesId),padding=50;
      const minX=Math.min(...contexts.map(area=>area.container.x))-padding,maxX=Math.max(...contexts.map(area=>area.container.x+area.container.width))+padding;
      const minY=Math.min(...contexts.map(area=>area.container.y))-padding,maxY=Math.max(...contexts.map(area=>area.container.y+area.container.height))+padding;
      const width=maxX-minX,height=maxY-minY,zoom=Math.max(.28,Math.min(.75,Math.min(viewport.clientWidth/width,viewport.clientHeight/height)));
      state.canvas.zoom=zoom;state.canvas.panX=-minX*zoom+(viewport.clientWidth-width*zoom)/2;state.canvas.panY=-minY*zoom+(viewport.clientHeight-height*zoom)/2;updateTransform();
    },createdAreas.guidesId);
    const folderAreaDrag=await dragPointer(page.locator("[data-code-map-folder-area-id='main'][data-logical-node-id='folder:samples']"),page.locator(`[data-code-map-folder-area="${createdAreas.guidesId}"] .code-map-folder-area-head`),{beforeDrop:async()=>page.evaluate(id=>({highlighted:document.querySelector(`[data-code-map-folder-area="${id}"]`).classList.contains("folder-item-drop-target")}),createdAreas.guidesId)});
    const movedFolderArea=folderAreaDrag.state;
    if(!movedFolderArea.highlighted)throw new Error("Target area was not highlighted for a physical folder move.");
    await page.waitForFunction(id=>codeMapProjectTree?.entries?.some(item=>item.path==="guides/samples")&&codeMapFolderProjection.areas.find(area=>area.id===id)?.path==="guides/samples",createdAreas.samplesId);
    if(await fs.readFile(path.join(fixture,"guides","samples","readme.txt"),"utf8")!=="samples fixture\n")throw new Error("Folder contents changed during an area-to-area move.");

    const secondaryBeforeBreadcrumbs=await page.evaluate(()=>codeMapFolderProjection.areas.map(area=>({id:area.id,path:area.path,x:area.x,y:area.y,width:area.width,height:area.height})));
    await page.locator("[data-code-map-folder-area-id='main'][data-logical-node-id='folder:docs']").dblclick();
    await page.waitForFunction(()=>codeMapFolderProjection.rootPath==="docs");
    await page.locator("#codeMapFolderBreadcrumbs [data-folder-path='']").click();
    await page.waitForFunction(()=>codeMapFolderProjection.rootPath==="");
    const secondaryAfterBreadcrumbs=await page.evaluate(async()=>{
      await saveCodeMapLayoutNow();
      const loaded=await window.desktopAPI.codeMap.load();
      return {areas:codeMapFolderProjection.areas.map(area=>({id:area.id,path:area.path,x:area.x,y:area.y,width:area.width,height:area.height})),saved:loaded.layout.folderProjection.areas};
    });
    if(JSON.stringify(secondaryAfterBreadcrumbs.areas)!==JSON.stringify(secondaryBeforeBreadcrumbs)||secondaryAfterBreadcrumbs.saved.length!==2)throw new Error(`Breadcrumb navigation changed secondary areas: ${JSON.stringify({secondaryBeforeBreadcrumbs,secondaryAfterBreadcrumbs})}`);
    await page.evaluate(guidesId=>{
      const contexts=codeMapFolderAreaContexts().filter(area=>area.id==="main"||area.id===guidesId),padding=50;
      const minX=Math.min(...contexts.map(area=>area.container.x))-padding,maxX=Math.max(...contexts.map(area=>area.container.x+area.container.width))+padding;
      const minY=Math.min(...contexts.map(area=>area.container.y))-padding,maxY=Math.max(...contexts.map(area=>area.container.y+area.container.height))+padding;
      const width=Math.max(1,maxX-minX),height=Math.max(1,maxY-minY),zoom=Math.max(.3,Math.min(1,Math.min(viewport.clientWidth/width,viewport.clientHeight/height)));
      state.canvas.zoom=zoom;state.canvas.panX=-minX*zoom+(viewport.clientWidth-width*zoom)/2;state.canvas.panY=-minY*zoom+(viewport.clientHeight-height*zoom)/2;updateTransform();
    },createdAreas.guidesId);
    await dragPointer(page.locator("[data-code-map-folder-area-id='main'][data-logical-node-id='folder:tools']"),page.locator(`[data-code-map-folder-area="${createdAreas.guidesId}"] .code-map-folder-area-head`));
    await page.waitForFunction(()=>codeMapProjectTree?.entries?.some(item=>item.path==="guides/tools")&&!codeMapProjectTree.entries.some(item=>item.path==="tools"));
    if(await fs.readFile(path.join(fixture,"guides","tools","readme.txt"),"utf8")!=="tools fixture\n")throw new Error("A real Playwright drag did not preserve the moved folder contents.");
    const outsideCanvasDrop=await page.evaluate(()=>{
      state.canvas.zoom=.25;
      state.canvas.panX=Math.round(viewport.clientWidth*.58);
      state.canvas.panY=40;
      updateTransform();
      const viewportRect=viewport.getBoundingClientRect(),canvasRect=canvas.getBoundingClientRect();
      const point={x:viewportRect.left+viewportRect.width*.2,y:viewportRect.top+Math.min(260,viewportRect.height*.3)};
      const hit=document.elementFromPoint(point.x,point.y);
      return {
        point,
        viewport:{left:viewportRect.left,top:viewportRect.top,right:viewportRect.right,bottom:viewportRect.bottom},
        canvas:{left:canvasRect.left,top:canvasRect.top,right:canvasRect.right,bottom:canvasRect.bottom},
        hit:hit?`${hit.tagName}.${hit.className}`:null,
        hitInsideViewport:Boolean(hit&&viewport.contains(hit)),
        hitInsideCanvas:Boolean(hit&&canvas.contains(hit))
      };
    });
    if(!outsideCanvasDrop.hitInsideViewport||outsideCanvasDrop.hitInsideCanvas)throw new Error(`Could not select a visible drop point outside the fixed inner canvas: ${JSON.stringify(outsideCanvasDrop)}`);
    const configTreeRow=page.locator("[data-tree-directory='config']");
    await configTreeRow.scrollIntoViewIfNeeded();
    const configTreeBox=await configTreeRow.boundingBox();
    if(!configTreeBox)throw new Error("Could not resolve the real mouse-drag coordinates.");
    const configStart={x:configTreeBox.x+Math.min(80,configTreeBox.width*.6),y:configTreeBox.y+configTreeBox.height/2};
    const configDrop=outsideCanvasDrop.point;
    await page.mouse.move(configStart.x,configStart.y);
    await page.mouse.down();
    await page.mouse.move(configStart.x+12,configStart.y,{steps:2});
    await page.mouse.move(configDrop.x,configDrop.y,{steps:12});
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const realPointerDrag=await page.evaluate(dropPoint=>{
      const hit=document.elementFromPoint(dropPoint.x,dropPoint.y);
      const preview=codeMapFolderDropPreview?.getBoundingClientRect();
      return {
      active:Boolean(codeMapPointerDrag?.active),
      ghost:Boolean(document.querySelector(".code-map-pointer-drag-ghost")),
      target:viewport.classList.contains("folder-area-create-target"),
      preview:Boolean(codeMapFolderDropPreview&&!codeMapFolderDropPreview.hidden&&preview),
      previewAnchorOffset:preview?{
        x:Math.abs(preview.left+preview.width/2-dropPoint.x),
        y:Math.abs(preview.top+124*state.canvas.zoom-dropPoint.y)
      }:null,
      hit:hit?`${hit.tagName}.${hit.className}`:null,
      hitInsideViewport:Boolean(hit&&viewport.contains(hit)),
      hitInsideCanvas:Boolean(hit&&canvas.contains(hit)),
      point:dropPoint
      };
    },configDrop);
    if(!realPointerDrag.active||!realPointerDrag.ghost||!realPointerDrag.target||!realPointerDrag.preview||realPointerDrag.previewAnchorOffset.x>3||realPointerDrag.previewAnchorOffset.y>3||!realPointerDrag.hitInsideViewport||realPointerDrag.hitInsideCanvas)throw new Error(`A physical mouse gesture outside the fixed inner canvas did not activate folder dragging: ${JSON.stringify(realPointerDrag)}`);
    await page.mouse.up();
    await page.waitForFunction(()=>codeMapFolderProjection.areas.some(area=>area.path==="config"));
    const configAreaId=await page.evaluate(()=>codeMapFolderProjection.areas.find(area=>area.path==="config").id);
    const placedArea=await page.evaluate(({areaId,dropPoint})=>{
      const root=document.querySelector(`[data-code-map-folder-area-id="${CSS.escape(areaId)}"][data-code-kind="root"]`),rect=root?.getBoundingClientRect();
      return {
        selected:document.querySelector(`[data-code-map-folder-area="${CSS.escape(areaId)}"]`)?.classList.contains("area-selected"),
        rootOffset:rect?{x:Math.abs(rect.left+rect.width/2-dropPoint.x),y:Math.abs(rect.top+rect.height/2-dropPoint.y)}:null
      };
    },{areaId:configAreaId,dropPoint:configDrop});
    if(!placedArea.selected||!placedArea.rootOffset||placedArea.rootOffset.x>3||placedArea.rootOffset.y>3)throw new Error(`The folder area was not placed under the mouse: ${JSON.stringify(placedArea)}`);
    if(await fs.readFile(path.join(fixture,"config","readme.txt"),"utf8")!=="config fixture\n")throw new Error("Dragging a folder from the right tree onto the main area physically moved it instead of creating an area.");
    await page.locator(`[data-code-map-folder-area-id="${configAreaId}"][data-code-kind="root"]`).click();
    await page.keyboard.press("Delete");
    await page.waitForFunction(()=>!codeMapFolderProjection.areas.some(area=>area.path==="config"));
    if(await fs.readFile(path.join(fixture,"config","readme.txt"),"utf8")!=="config fixture\n")throw new Error("Delete removed files instead of only removing the selected area.");
    const mediaAreaId=await page.evaluate(dropPoint=>{
      addCodeMapFolderArea("media",codeMapWorldPointFromClient(dropPoint.x,dropPoint.y));
      return codeMapFolderProjection.areas.find(area=>area.path==="media").id;
    },configDrop);
    await page.locator(`[data-code-map-folder-area="${mediaAreaId}"] .code-map-folder-area-close`).click();
    await page.waitForFunction(()=>!codeMapFolderProjection.areas.some(area=>area.path==="media"));
    if(await fs.readFile(path.join(fixture,"media","readme.txt"),"utf8")!=="media fixture\n")throw new Error("The area close button removed files instead of only removing the visual area.");
    const visualAreaRemoval=await page.evaluate(()=>({selectedArea:codeMapSelectedFolderAreaId,toast:document.getElementById("toast").textContent}));
    if(visualAreaRemoval.selectedArea!==null||!visualAreaRemoval.toast.includes("Файлы сохранены"))throw new Error(`Area-only removal was not explained clearly: ${JSON.stringify(visualAreaRemoval)}`);
    await page.evaluate(()=>{codeMapFolderProjection.needsFit=true;renderCodeMapCanvas();});
    const secondaryCountBeforeMainDelete=await page.evaluate(()=>codeMapFolderProjection.areas.length);
    await page.locator("[data-code-map-folder-area-id='main'][data-code-kind='root']").click();
    await page.keyboard.press("Delete");
    const mainProtected=await page.evaluate(()=>({main:Boolean(document.querySelector("[data-code-map-folder-area='main']")),secondaryCount:codeMapFolderProjection.areas.length,toast:document.getElementById("toast").textContent}));
    if(!mainProtected.main||mainProtected.secondaryCount!==secondaryCountBeforeMainDelete||!mainProtected.toast.includes("Главную область нельзя убрать"))throw new Error(`The main folder area was not protected from Delete: ${JSON.stringify(mainProtected)}`);
    const multiArea={created:createdAreas.areas.map(area=>area.path),areaCreation,stationarySecondAreaPreview:createdAreas.samplesDrag.stationary,centeredMainArea,mainAreaFocus,resized:{before:guideWidthBefore,after:guideWidthAfter},fileMovedTo:"guides/move-me.txt",folderMovedTo:"guides/samples",pointerFolderMovedTo:"guides/tools",treeFolderDropCreatesAreaAnywhere:true,outsideCanvasDrop,realPointerDrag,placedArea,visualAreaRemoval:{deleteKey:true,closeButton:true,filesPreserved:true,mainProtected:true},breadcrumbsPreserved:true,persisted:secondaryAfterBreadcrumbs.saved.length};
    await page.screenshot({path:path.join(output,"03a-multiple-folder-areas.png"),fullPage:false});

    await page.locator("[data-code-node-id='folder:src']").dblclick();
    await page.waitForSelector("[data-code-node-id='folder-file:src/calculator.mjs']");
    await page.locator("[data-code-node-id='folder-file:src/calculator.mjs']").dblclick();
    await page.waitForSelector("#codeMapEditorWorkspace:not([hidden])");
    await page.waitForFunction(()=>codeMapActiveFile==="src/calculator.mjs",{timeout:30000});
    const editor=await page.evaluate(()=>({file:codeMapActiveFile,dirty:codeMapEditorIsDirty,open:codeMapEditorOpen,status:codeMapEditorStatus.textContent,toast:document.getElementById("toast").textContent}));
    if(editor.file!=="src/calculator.mjs"||editor.dirty)throw new Error(`Code capsule did not open a clean source editor: ${JSON.stringify(editor)}`);
    await page.screenshot({path:path.join(output,"04-code-editor.png"),fullPage:false});
    if(errors.length)throw new Error(`Renderer errors:\n${errors.join("\n")}`);
    process.stdout.write(JSON.stringify({ok:true,fixture,folderState,treePreview,fileMove,multiArea,preview,editor,output},null,2)+"\n");
  }finally{
    await app.close();
    if(!projectOverride)await fs.rm(fixture,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
}

main().catch(error=>{process.stderr.write(`${error.stack||error.message}\n`);process.exitCode=1;});
