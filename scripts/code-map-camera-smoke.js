"use strict";

const path=require("path");
const os=require("os");
const fs=require("fs/promises");
const { _electron:electron }=require("playwright-core");

async function createCameraFixture(){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"vsc-code-map-camera-"));
  const settings=path.join(root,"src","AiGameCompanion.App","ViewModels","Settings");
  await fs.mkdir(settings,{recursive:true});
  const simple=["AudioInputDeviceOptionViewModel","GameKnowledgeResearchModelCatalogRowViewModel","SpeechToTextMethodOptionViewModel"];
  await Promise.all(simple.map(name=>fs.writeFile(path.join(settings,`${name}.cs`),`namespace AiGameCompanion.App.ViewModels.Settings;\npublic sealed class ${name} { public string Name() => \"${name}\"; }\n`,"utf8")));
  const methods=Array.from({length:710},(_,index)=>`  public int Probe${index}(int value) => value + ${index};`).join("\n");
  await fs.writeFile(path.join(settings,"SettingsViewModel.cs"),`namespace AiGameCompanion.App.ViewModels.Settings;\npublic sealed class SettingsViewModel {\n${methods}\n}\n`,"utf8");
  for(const directory of ["src/generated","tests/generated","tools/generated"])await fs.mkdir(path.join(root,...directory.split("/")),{recursive:true});
  const writes=[];
  for(let index=0;index<1020;index++){
    const bucket=index%3===0?"src":index%3===1?"tests":"tools";
    writes.push(fs.writeFile(path.join(root,bucket,"generated",`module-${index}.mjs`),`export function item${index}(value){ return value + ${index}; }\n`,"utf8"));
  }
  await Promise.all(writes);
  return root;
}

async function main(){
  const appRoot=path.resolve(__dirname,"..");
  const ownsFixture=!process.argv[2];
  const projectRoot=process.argv[2]?path.resolve(process.argv[2]):await createCameraFixture();
  const output=path.join(appRoot,"artifacts","screenshots","code-map-camera");
  await fs.mkdir(output,{recursive:true});
  const packaged=process.env.VSC_CAMERA_EXECUTABLE||"";
  const env={...process.env,VSC_UI_AUTOMATION:"1"};delete env.ELECTRON_RUN_AS_NODE;
  const application=await electron.launch({executablePath:packaged||require("electron"),args:packaged?[]:[appRoot],cwd:packaged?path.dirname(packaged):appRoot,env});
  const page=await application.firstWindow();
  const errors=[];page.on("pageerror",error=>errors.push(error.stack||error.message));
  try{
    await page.setViewportSize({width:1360,height:835});
    await page.waitForFunction(()=>Boolean(window.desktopAPI?.tasks?.connectProject),null,{timeout:30000});
    await page.waitForTimeout(1200);
    await page.evaluate(async selectedProject=>{
      const result=await window.desktopAPI.tasks.connectProject(selectedProject);
      activeProjectPath=result.projectRoot;
      setWorkspaceView("code");
      await refreshCodeMapStatus();
    },projectRoot);
    await page.waitForFunction(()=>codeMapDocument?.files?.length>1000,null,{timeout:120000});
    await page.evaluate(()=>{
      codeMapCodeView="structure";codeMapCodeViewControl.value="structure";
      codeMapFocusPath=["project"];codeMapFocusTailCollapsed=false;codeMapSelectedId=null;
      state.canvas.zoom=.44289025;state.canvas.panX=918;state.canvas.panY=-940;
      codeMapRepresentationViewports.structure={zoom:state.canvas.zoom,panX:state.canvas.panX,panY:state.canvas.panY};
      codeMapSemanticCameraNeedsValidation=true;renderCodeMapCanvas();
    });
    await page.waitForSelector('.code-map-node[data-logical-node-id="project"]',{timeout:30000});
    await page.waitForFunction(()=>{
      const card=document.querySelector('.code-map-node[data-logical-node-id="project"]'),view=document.getElementById("viewport");
      if(!card||!view)return false;
      const item=card.getBoundingClientRect(),bounds=view.getBoundingClientRect();
      return item.left<bounds.right&&item.right>bounds.left&&item.top<bounds.bottom&&item.bottom>bounds.top;
    });
    const initial=await page.evaluate(()=>{
      const card=document.querySelector('.code-map-node[data-logical-node-id="project"]').getBoundingClientRect(),bounds=viewport.getBoundingClientRect();
      const levelOne=[...document.querySelectorAll('.code-map-node[data-code-depth="1"]')];
      return {files:codeMapDocument.files.length,symbols:codeMapDocument.symbols.length,zoom:state.canvas.zoom,panX:state.canvas.panX,panY:state.canvas.panY,centerOffset:{x:Math.round(card.left+card.width/2-(bounds.left+bounds.width/2)),y:Math.round(card.top+card.height/2-(bounds.top+bounds.height/2))},visibleCards:document.querySelectorAll(".code-map-node").length,levelOneCount:levelOne.length,levelOneRows:new Set(levelOne.map(item=>item.style.top)).size};
    });
    if(Math.abs(initial.centerOffset.x)>2||Math.abs(initial.centerOffset.y)>2||initial.levelOneCount!==3||initial.levelOneRows!==1)throw new Error(`Saved camera or horizontal root row was not recovered: ${JSON.stringify(initial)}`);

    const namespaceFolder="src/AiGameCompanion.App/ViewModels/Settings",namespaceFiles=["AudioInputDeviceOptionViewModel.cs","GameKnowledgeResearchModelCatalogRowViewModel.cs","SettingsViewModel.cs","SpeechToTextMethodOptionViewModel.cs"].map(name=>`${namespaceFolder}/${name}`),namespaceSwitch=[];
    await page.evaluate(folder=>focusCodeMapTarget(`folder:${folder}`,{camera:false,renderTree:false}),namespaceFolder);
    for(const filePath of namespaceFiles){
      const fileId=`file:${filePath}`;
      const cameraBefore=await page.evaluate(()=>({zoom:state.canvas.zoom,panX:state.canvas.panX,panY:state.canvas.panY}));
      await page.locator(`.code-map-node[data-logical-node-id="${fileId}"]`).evaluate(element=>element.click());
      await page.waitForFunction(id=>codeMapFocusPath.at(-1)===id,fileId);
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      namespaceSwitch.push(await page.evaluate(({id,pathValue,cameraBefore})=>{
        const fileCard=document.querySelector(`.code-map-node[data-logical-node-id="${CSS.escape(id)}"]`),depth=Number(fileCard?.dataset.codeDepth),nextCards=[...document.querySelectorAll(`.code-map-node[data-code-depth="${depth+1}"]`)];
        return {path:pathValue,selected:fileCard?.classList.contains("selected"),namespaceLabel:fileCard?.querySelector(".code-map-hidden-namespace")?.textContent||"",nextNames:nextCards.map(card=>card.querySelector(".node-title")?.textContent||""),nextKinds:nextCards.map(card=>card.dataset.codeKind),namespaceCards:document.querySelectorAll('.code-map-node[data-code-kind="namespace"]').length,breadcrumbs:[...document.querySelectorAll(".code-map-folder-crumb")].map(item=>item.textContent),cameraBefore,cameraAfter:{zoom:state.canvas.zoom,panX:state.canvas.panX,panY:state.canvas.panY}};
      },{id:fileId,pathValue:filePath,cameraBefore}));
    }
    for(const item of namespaceSwitch){const expected=item.path.split("/").at(-1).replace(/\.cs$/i,""),cameraStable=item.cameraBefore.zoom===item.cameraAfter.zoom&&item.cameraBefore.panX===item.cameraAfter.panX&&item.cameraBefore.panY===item.cameraAfter.panY;if(!item.selected||!item.namespaceLabel.includes("AiGameCompanion.App.ViewModels.Settings")||item.namespaceCards!==0||!item.nextNames.includes(expected)||item.nextKinds.includes("namespace")||item.breadcrumbs.some(value=>value==="AiGameCompanion.App.ViewModels.Settings")||!cameraStable)throw new Error(`Single C# namespace or stable selection camera failed for ${item.path}: ${JSON.stringify(item)}`);}

    const beforeExpand=await page.evaluate(()=>({zoom:state.canvas.zoom,panX:state.canvas.panX,panY:state.canvas.panY}));
    await page.locator('.code-map-node[data-logical-node-id="folder:src"] [data-code-action="toggle"]').evaluate(button=>button.click());
    const afterExpand=await page.evaluate(()=>({zoom:state.canvas.zoom,panX:state.canvas.panX,panY:state.canvas.panY,path:codeMapFocusPath.slice()}));
    if(beforeExpand.zoom!==afterExpand.zoom||beforeExpand.panX!==afterExpand.panX||beforeExpand.panY!==afterExpand.panY||afterExpand.path.at(-1)!=="folder:src")throw new Error(`Expanding a branch moved the camera: ${JSON.stringify({beforeExpand,afterExpand})}`);

    await page.locator("#fitView").click();
    const fitted=await page.evaluate(()=>{
      const bounds=viewport.getBoundingClientRect(),cards=[...document.querySelectorAll(".code-map-node")].map(item=>item.getBoundingClientRect());
      return {zoom:state.canvas.zoom,count:cards.length,inside:cards.every(card=>card.left>=bounds.left-2&&card.right<=bounds.right+2&&card.top>=bounds.top-2&&card.bottom<=bounds.bottom+2)};
    });
    if(!fitted.inside)throw new Error(`All visible code-map cards were not fitted: ${JSON.stringify(fitted)}`);
    await page.screenshot({path:path.join(output,packaged?"stable-camera.png":"development-camera.png")});

    const denseTarget=await page.evaluate(()=>{
      codeMapSignificanceFilter="all";codeMapSignificanceControl.value="all";
      const candidates=(codeMapIndexCache?.files||[]).map(file=>({file,count:(codeMapIndexCache.symbolsByFile.get(file.path)||[]).length})).sort((left,right)=>right.count-left.count),target=candidates[0];
      if(!target?.file)return null;
      focusCodeMapTarget(target.file.id,{camera:false,renderTree:false});
      const symbols=codeMapIndexCache.symbolsByFile.get(target.file.path)||[],childCounts=new Map();for(const symbol of symbols)if(symbol.parentId)childCounts.set(symbol.parentId,(childCounts.get(symbol.parentId)||0)+1);const container=[...childCounts.entries()].sort((left,right)=>right[1]-left[1])[0];
      return {id:target.file.id,path:target.file.path,symbols:target.count,containerId:container?.[0]||null,containerChildren:container?.[1]||0};
    });
    if(!denseTarget||denseTarget.symbols<20)throw new Error(`Could not find a dense real source file: ${JSON.stringify(denseTarget)}`);
    await page.waitForSelector('#codeMapCanvasConnections [data-code-bundle="level-connection"]',{state:"attached"});
    const structureAreas=await page.evaluate(()=>{
      const bands=[...document.querySelectorAll(".code-map-code-level")],links=[...document.querySelectorAll('#codeMapCanvasConnections [data-code-bundle="level-connection"]')];let maxError=0;
      links.forEach((link,index)=>{const start=link.getPointAtLength(0),end=link.getPointAtLength(link.getTotalLength()),previous=bands[index],current=bands[index+1];maxError=Math.max(maxError,Math.abs(start.y-((Number.parseFloat(previous.style.top)||previous.offsetTop)+previous.offsetHeight)),Math.abs(end.y-(Number.parseFloat(current.style.top)||current.offsetTop)));});
      return {areas:bands.length,links:links.length,maxError,cardLinks:document.querySelectorAll('#codeMapCanvasConnections [data-code-bundle="drop"]').length};
    });
    if(structureAreas.areas<2||structureAreas.links!==structureAreas.areas-1||structureAreas.cardLinks!==0||structureAreas.maxError>.01)throw new Error(`Real structure view did not use area-to-area connections: ${JSON.stringify({denseTarget,structureAreas})}`);
    await page.evaluate(()=>fitCodeMapSemanticCanvas());
    await page.screenshot({path:path.join(output,packaged?"stable-area-connections.png":"development-area-connections.png")});
    await page.evaluate(target=>{codeMapCodeView="file";codeMapCodeViewControl.value="file";syncCodeMapProjectionControls();focusCodeMapTarget(target.containerId||target.id,{camera:false,renderTree:false});},denseTarget);
    const denseSelected=await page.evaluate(containerId=>{
      const children=(codeMapIndexCache.childrenByParent.get(containerId)||[]).filter(codeMapSymbolVisible),selected=children.at(-1);if(selected)focusCodeMapTarget(selected.id,{camera:false,renderTree:false});return {id:selected?.id||null,total:children.length};
    },denseTarget.containerId);
    if(!denseSelected.id||denseSelected.total<=12)throw new Error(`Could not select a real file member beyond the visible limit: ${JSON.stringify({denseTarget,denseSelected})}`);
    await page.waitForFunction(id=>Boolean(document.querySelector(`.code-map-node.selected[data-logical-node-id="${CSS.escape(id)}"]`)),denseSelected.id);
    await page.waitForSelector('#codeMapCanvasConnections [data-code-bundle="drop"]',{state:"attached"});
    await page.evaluate(()=>fitCodeMapSemanticCanvas());
    const denseConnections=await page.evaluate(async()=>{
      const svg=document.getElementById("codeMapCanvasConnections"),drops=[...svg.querySelectorAll('[data-code-bundle="drop"][data-code-bundle-child]')];
      const measure=()=>{const matrix=svg.getScreenCTM();let maxError=0;for(const drop of drops){const card=document.querySelector(`[data-code-node-id="${CSS.escape(drop.dataset.codeBundleChild)}"]`);if(!card)continue;const point=drop.dataset.codeBundleChildPoint==="start"?drop.getPointAtLength(0):drop.getPointAtLength(drop.getTotalLength()),screen=new DOMPoint(point.x,point.y).matrixTransform(matrix),box=card.getBoundingClientRect(),expected={x:box.left+box.width/2,y:drop.dataset.codeBundleChildPort==="bottom"?box.bottom:box.top};maxError=Math.max(maxError,Math.hypot(screen.x-expected.x,screen.y-expected.y));}return maxError;};
      const camera={zoom:state.canvas.zoom,panX:state.canvas.panX,panY:state.canvas.panY},zoomAlignment=[];
      for(const zoom of [.25,.59,1]){state.canvas.zoom=zoom;updateTransform();await new Promise(requestAnimationFrame);zoomAlignment.push({zoom,maxError:measure()});}
      Object.assign(state.canvas,camera);updateTransform();await new Promise(requestAnimationFrame);
      const maxError=measure();
      const viewBox=svg.getAttribute("viewBox").split(/\s+/).map(Number);
      return {drops:drops.length,maxError,zoomAlignment,selectedVisible:Boolean(document.querySelector(".code-map-node.selected")),worldWidth:Number(svg.getAttribute("width")),worldHeight:Number(svg.getAttribute("height")),viewBoxWidth:viewBox[2],viewBoxHeight:viewBox[3],canvasWidth:Number.parseFloat(canvas.style.width),canvasHeight:Number.parseFloat(canvas.style.height),trunks:svg.querySelectorAll('[data-code-bundle="trunk"]').length,buses:svg.querySelectorAll('[data-code-bundle="bus"]').length};
    });
    if(denseConnections.drops<10||!denseConnections.selectedVisible||denseConnections.maxError>1.1||denseConnections.zoomAlignment.some(item=>item.maxError>1.1)||denseConnections.worldWidth!==denseConnections.viewBoxWidth||denseConnections.worldHeight!==denseConnections.viewBoxHeight||denseConnections.worldWidth!==denseConnections.canvasWidth||denseConnections.worldHeight!==denseConnections.canvasHeight)throw new Error(`Dense real-project connections are misaligned: ${JSON.stringify({denseTarget,denseSelected,denseConnections})}`);
    await page.screenshot({path:path.join(output,packaged?"stable-dense-connections.png":"development-dense-connections.png")});
    if(errors.length)throw new Error(`Renderer errors:\n${errors.join("\n\n")}`);
    const report={ok:true,packaged:Boolean(packaged),projectRoot,initial,namespaceSwitch,branchCamera:{before:beforeExpand,after:afterExpand},fitted,denseTarget,denseSelected,structureAreas,denseConnections,output};
    await fs.writeFile(path.join(output,packaged?"stable-report.json":"report.json"),JSON.stringify(report,null,2),"utf8");
    process.stdout.write(`${JSON.stringify(report,null,2)}\n`);
  }finally{
    await application.close();
    if(ownsFixture)await fs.rm(projectRoot,{recursive:true,force:true});
  }
}

main().catch(error=>{
  process.stderr.write(`${error.stack||error.message}\n`);
  process.exitCode=1;
});
