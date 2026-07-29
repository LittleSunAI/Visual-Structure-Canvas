"use strict";

const path=require("path");
const fs=require("fs/promises");
const { _electron:electron }=require("playwright-core");

async function main(){
  const applicationRoot=path.resolve(__dirname,"..");
  const packagedExecutable=process.env.VSC_LAYER_EXECUTABLE||process.argv[2]||"";
  const runRoot=path.join(applicationRoot,"artifacts","workspace-layer-transitions",new Date().toISOString().replace(/[:.]/g,"-"));
  const projectRoot=path.join(runRoot,"project");
  await fs.mkdir(projectRoot,{recursive:true});
  await fs.writeFile(path.join(projectRoot,"math.js"),[
    'import { clamp } from "./numbers.js";',
    'export function add(left,right){ return clamp(left+right,-100,100); }',
    'export function multiply(left,right){ return clamp(left*right,-100,100); }',
    'export function calculate(kind,left,right){ return kind==="multiply"?multiply(left,right):add(left,right); }'
  ].join("\n"),"utf8");
  await fs.writeFile(path.join(projectRoot,"numbers.js"),'export function clamp(value,min,max){ return Math.max(min,Math.min(max,value)); }\n',"utf8");
  await fs.mkdir(path.join(projectRoot,"features"),{recursive:true});
  await fs.writeFile(path.join(projectRoot,"features","format.js"),'export function formatResult(value){ return `Result: ${value}`; }\n',"utf8");

  const environment={...process.env,VSC_UI_AUTOMATION:"1"};
  delete environment.ELECTRON_RUN_AS_NODE;
  const application=await electron.launch({
    executablePath:packagedExecutable?path.resolve(packagedExecutable):require("electron"),
    args:packagedExecutable?[]:[applicationRoot],
    cwd:packagedExecutable?path.dirname(path.resolve(packagedExecutable)):applicationRoot,
    env:environment
  });
  const page=await application.firstWindow();
  const rendererErrors=[];
  page.on("pageerror",error=>rendererErrors.push(error.stack||error.message));

  const audit=()=>page.evaluate(()=>( {
    workspaceView,
    projection:codeMapProjection,
    representation:codeMapCodeView,
    ideaNodes:document.querySelectorAll(".node:not(.code-map-node)").length,
    layouts:document.querySelectorAll(".layout-item").length,
    codeNodes:document.querySelectorAll(".code-map-node").length,
    codeLevels:document.querySelectorAll(".code-map-code-level").length,
    folderAreas:document.querySelectorAll(".code-map-folder-area").length,
    codeConnectionLayers:document.querySelectorAll("#codeMapCanvasConnections").length,
    ghosts:document.querySelectorAll(".code-map-folder-drop-preview,.code-map-file-drag-ghost,.layout-draft").length,
    dropTargets:document.querySelectorAll(".file-drop-target,.folder-item-drop-target,.connection-target,.dragging").length,
    duplicateIds:[...document.querySelectorAll("[id]")].map(element=>element.id).filter((id,index,all)=>all.indexOf(id)!==index),
    transitionVisible:!workspaceLayerTransition.hidden,
    transitionKind:viewport.dataset.layerTransition||"",
    editorVisible:!codeMapEditorWorkspace.hidden,
    previewVisible:!filePreviewOverlay.hidden
  }));
  const waitForLayerSettled=()=>page.waitForFunction(()=>workspaceLayerTransition.hidden,null,{timeout:2000});

  try{
    await page.setViewportSize({width:1440,height:900});
    await page.waitForFunction(()=>Boolean(window.desktopAPI?.codeMap));
    await page.evaluate(()=>{
      localStorage.removeItem("companion_architecture_last_project_path_v1");
      localStorage.setItem("companion_architecture_workspace_view_v1","ideas");
    });
    await page.reload();
    await page.waitForFunction(()=>Boolean(window.desktopAPI?.codeMap));
    await page.evaluate(async root=>openProject(root),projectRoot);
    await page.waitForFunction(root=>activeProjectPath===root,projectRoot);
    await page.locator("#codeMapView").click();
    await page.waitForFunction(()=>workspaceView==="code"&&Boolean(codeMapDocument?.files?.length)&&Boolean(document.querySelector(".code-map-node")),null,{timeout:120000});
    if(await page.locator("#codeMapPresentationBody").isHidden())await page.locator("#codeMapPresentationToggle").click();

    const transitions=[];
    const switchProjection=async projection=>{
      await page.locator(projection==="folders"?"#codeMapProjectionFolders":"#codeMapProjectionCode").click();
      await page.waitForFunction(value=>codeMapProjection===value&&Boolean(document.querySelector(value==="folders"?".code-map-folder-area":".code-map-code-level,.code-map-node")),projection);
      await waitForLayerSettled();
      const state=await audit();transitions.push({name:`projection:${projection}`,state});
      if(state.transitionVisible||state.ghosts||state.dropTargets||state.duplicateIds.length)throw new Error(`Projection transition left transient DOM: ${JSON.stringify(state)}`);
      if(projection==="folders"&&(state.ideaNodes||state.layouts||state.codeLevels||state.codeConnectionLayers!==0||!state.folderAreas))throw new Error(`Folder layer is mixed with another layer: ${JSON.stringify(state)}`);
      if(projection==="structure"&&(state.ideaNodes||state.layouts||state.folderAreas||!state.codeNodes||!state.codeLevels||state.codeConnectionLayers!==1))throw new Error(`Code layer is mixed with another layer: ${JSON.stringify(state)}`);
    };

    await page.evaluate(()=>{
      const garbage=document.createElement("div");garbage.className="code-map-folder-drop-preview dragging";canvas.appendChild(garbage);
      viewport.classList.add("drop-ready","folder-area-create-target");
      selectionBox.style.display="block";
      temporaryConnection.hidden=false;temporaryConnection.setAttribute("d","M 0 0 L 20 20");
    });
    await switchProjection("folders");
    await switchProjection("structure");

    const representations=["structure","file","calls","dependencies","impact","cycles"];
    for(const representation of representations){
      await page.evaluate(value=>{
        const firstFile=codeMapDocument.files[0];
        codeMapSelectedId=firstFile?.id||"project";codeMapTreeSelectedFile=firstFile?.path||null;
        codeMapCodeViewControl.value=value;codeMapCodeViewControl.dispatchEvent(new Event("change",{bubbles:true}));
      },representation);
      await page.waitForFunction(value=>codeMapCodeView===value&&Boolean(document.querySelector(".code-map-code-level,.code-map-node")),representation);
      await waitForLayerSettled();
      const state=await audit();transitions.push({name:`representation:${representation}`,state});
      if(state.transitionVisible||state.folderAreas||state.ideaNodes||state.layouts||state.ghosts||state.dropTargets||state.duplicateIds.length||state.codeConnectionLayers!==1)throw new Error(`Representation layer is not clean: ${JSON.stringify(state)}`);
    }

    await page.evaluate(()=>setCodeMapRightTab("details"));
    await page.evaluate(()=>setCodeMapRightTab("relations"));
    await page.evaluate(()=>setCodeMapRightTab("project"));
    await page.waitForTimeout(220);
    const paneState=await page.evaluate(()=>( {visible:[...codeMapRightPanel.querySelectorAll("[data-code-map-pane]")].filter(pane=>!pane.hidden).map(pane=>pane.dataset.codeMapPane),animated:codeMapRightPanel.querySelectorAll(".layer-pane-enter").length}));
    if(paneState.visible.length!==1||paneState.visible[0]!=="project"||paneState.animated)throw new Error(`Right panes did not settle: ${JSON.stringify(paneState)}`);

    const sourcePath=await page.evaluate(()=>codeMapDocument.files.find(file=>file.path.endsWith("math.js"))?.path||codeMapDocument.files[0]?.path);
    await page.evaluate(file=>openCodeMapFile(file),sourcePath);
    await page.waitForFunction(()=>codeMapEditorOpen&&!codeMapEditorWorkspace.hidden);
    await waitForLayerSettled();
    let state=await audit();transitions.push({name:"map:editor",state});
    if(state.transitionVisible||!state.editorVisible||state.previewVisible)throw new Error(`Editor transition did not settle: ${JSON.stringify(state)}`);
    await page.locator("#codeMapEditorBack").click();
    await page.waitForFunction(()=>!codeMapEditorOpen&&codeMapEditorWorkspace.hidden);
    await waitForLayerSettled();
    state=await audit();transitions.push({name:"editor:map",state});
    if(state.transitionVisible||state.editorVisible||state.folderAreas||state.ideaNodes||state.layouts)throw new Error(`Return from editor left another layer: ${JSON.stringify(state)}`);

    for(let index=0;index<4;index++){
      await page.locator("#ideaMapView").click();
      await page.waitForFunction(()=>workspaceView==="ideas");
      await waitForLayerSettled();
      state=await audit();
      if(state.transitionVisible||state.codeNodes||state.codeLevels||state.folderAreas||state.codeConnectionLayers||state.ghosts||state.dropTargets||state.duplicateIds.length)throw new Error(`Code remnants after returning to ideas: ${JSON.stringify(state)}`);
      await page.locator("#codeMapView").click();
      await page.waitForFunction(()=>workspaceView==="code"&&Boolean(codeMapDocument?.files?.length)&&Boolean(document.querySelector(".code-map-node")),null,{timeout:120000});
      await waitForLayerSettled();
      state=await audit();
      if(state.transitionVisible||state.ideaNodes||state.layouts||state.folderAreas||!state.codeNodes||state.codeConnectionLayers!==1||state.ghosts||state.dropTargets||state.duplicateIds.length)throw new Error(`Idea remnants after returning to code: ${JSON.stringify(state)}`);
      transitions.push({name:`cycle:${index+1}`,state});
    }

    const disabledMotion=await page.evaluate(()=>{
      const previous={...interfaceSettings};
      applyInterfaceSettings({...previous,animations:false});
      const id=beginWorkspaceLayerTransition("code-representation","Не должно анимироваться");
      const result={id,visible:!workspaceLayerTransition.hidden,phase:viewport.dataset.layerPhase||""};
      applyInterfaceSettings(previous);
      return result;
    });
    if(disabledMotion.id!==0||disabledMotion.visible||disabledMotion.phase)throw new Error(`Disabled animations still started a workspace transition: ${JSON.stringify(disabledMotion)}`);

    if(rendererErrors.length)throw new Error(`Renderer errors:\n${rendererErrors.join("\n\n")}`);
    await page.screenshot({path:path.join(runRoot,"final-code-layer.png"),fullPage:false});
    const report={ok:true,packaged:Boolean(packagedExecutable),projectRoot,transitionCount:transitions.length,transitions,rendererErrors};
    await fs.writeFile(path.join(runRoot,"report.json"),JSON.stringify(report,null,2),"utf8");
    process.stdout.write(`${JSON.stringify({ok:true,packaged:Boolean(packagedExecutable),transitionCount:transitions.length,artifactRoot:runRoot},null,2)}\n`);
  }finally{
    await application.close();
  }
}

main().catch(error=>{process.stderr.write(`${error.stack||error.message}\n`);process.exitCode=1;});
