"use strict";

const path=require("path");
const os=require("os");
const fs=require("fs/promises");
const { _electron:electron }=require("playwright-core");

async function createFixture(){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"vsc-code-representations-"));
  await fs.mkdir(path.join(root,"src","services"),{recursive:true});
  await fs.mkdir(path.join(root,"src","controllers"),{recursive:true});
  await fs.mkdir(path.join(root,"src","cycle"),{recursive:true});
  const generatedRoot=path.join(root,"src","generated","deep","one","two");
  await fs.mkdir(generatedRoot,{recursive:true});
  await fs.writeFile(path.join(root,"src","storage.mjs"),[
    "export function persistInvoice(invoice){ return invoice; }",
    "export function auditInvoice(invoice){ return invoice; }"
  ].join("\n"),"utf8");
  await fs.writeFile(path.join(root,"src","services","payment.mjs"),[
    "import { persistInvoice } from '../storage.mjs';",
    "export function createInvoice(total){",
    "  const calculated = calculateTotal(total);",
    "  return saveInvoice(calculated);",
    "}",
    "export function calculateTotal(total){ return applyTax(total); }",
    "export function applyTax(total){ return total * 1.2; }",
    "export function saveInvoice(invoice){ return persistInvoice(invoice); }",
    "export function startHidden(value){ return tinyHelper(value); }",
    "function tinyHelper(value){ return finalStep(value); }",
    "export function finalStep(value){ return value; }",
    "export function recursive(value){ return value > 0 ? recursive(value - 1) : value; }"
  ].join("\n"),"utf8");
  await fs.writeFile(path.join(root,"src","controllers","checkout.mjs"),[
    "import { createInvoice } from '../services/payment.mjs';",
    "export function checkout(total){ return createInvoice(total); }"
  ].join("\n"),"utf8");
  await fs.writeFile(path.join(root,"src","cycle","alpha.mjs"),"import { beta } from './beta.mjs';\nexport function alpha(value){ return beta(value); }\n","utf8");
  await fs.writeFile(path.join(root,"src","cycle","beta.mjs"),"import { alpha } from './alpha.mjs';\nexport function beta(value){ return value > 0 ? alpha(value - 1) : value; }\n","utf8");
  for(let index=0;index<180;index++){
    const number=String(index).padStart(3,"0");
    await fs.writeFile(path.join(generatedRoot,`module-${number}.mjs`),[
      `export function generated${number}(value){ return generatedHelper${number}(value); }`,
      `function generatedHelper${number}(value){ return value + ${index}; }`
    ].join("\n"),"utf8");
  }
  return root;
}

function exactAttribute(value){return String(value).replace(/\\/g,"\\\\").replace(/"/g,'\\"');}

async function main(){
  const appRoot=path.resolve(__dirname,"..");
  const fixture=await createFixture();
  const output=path.join(appRoot,"artifacts","screenshots","code-map-representations");
  await fs.mkdir(output,{recursive:true});
  const packaged=process.env.VSC_REPRESENTATIONS_EXECUTABLE||"";
  const env={...process.env,VSC_UI_AUTOMATION:"1"};delete env.ELECTRON_RUN_AS_NODE;
  const application=await electron.launch({
    executablePath:packaged||require("electron"),
    args:packaged?[]:[appRoot],
    cwd:packaged?path.dirname(packaged):appRoot,
    env
  });
  const page=await application.firstWindow();
  const errors=[];page.on("pageerror",error=>errors.push(error.stack||error.message));
  try{
    await page.setViewportSize({width:1440,height:900});
    await page.waitForFunction(()=>Boolean(window.desktopAPI?.tasks?.connectProject),null,{timeout:30000});
    const indexSummary=await page.evaluate(async projectRoot=>{
      const startedAt=performance.now();
      const result=await window.desktopAPI.tasks.connectProject(projectRoot);
      activeProjectPath=result.projectRoot;
      setWorkspaceView("code");
      await refreshCodeMapStatus();
      if(!codeMapDocument?.symbols?.length)await scanCodeMap();
      document.getElementById("workspaceBody")?.classList.add("codex-collapsed");
      buildCodeMapIndexCache();
      renderCodeMapRightPanels();
      return {
        elapsedMs:Math.round(performance.now()-startedAt),
        files:codeMapDocument.files.map(file=>file.path),
        symbols:codeMapDocument.symbols.map(symbol=>({id:symbol.id,name:symbol.name,filePath:symbol.filePath})),
        edges:codeMapDocument.edges.map(edge=>({from:edge.from,to:edge.to,type:edge.type}))
      };
    },fixture);
    const symbol=name=>indexSummary.symbols.find(item=>item.name===name);
    for(const name of ["createInvoice","calculateTotal","applyTax","saveInvoice","startHidden","tinyHelper","finalStep","recursive","checkout"]){
      if(!symbol(name))throw new Error(`Scanner did not index ${name}: ${JSON.stringify(indexSummary.symbols)}`);
    }

    await page.locator("#codeMapPresentationToggle").click();
    await page.locator("#codeMapSignificance").selectOption("all");
    await page.evaluate(()=>{
      codeMapProjection="structure";codeMapProjectionControl.value="structure";
      codeMapCodeView="structure";codeMapCodeViewControl.value="structure";
      codeMapFocusPath=["project"];codeMapSelectedId=null;
      state.canvas.zoom=.44289025;state.canvas.panX=918;state.canvas.panY=-940;
      codeMapRepresentationViewports.structure={zoom:state.canvas.zoom,panX:state.canvas.panX,panY:state.canvas.panY};
      codeMapSemanticCameraNeedsValidation=true;
      renderCodeMapCanvas();
    });
    await page.waitForFunction(()=>{
      const root=document.querySelector('.code-map-node[data-logical-node-id="project"]'),view=document.getElementById("viewport");
      if(!root||!view)return false;
      const card=root.getBoundingClientRect(),bounds=view.getBoundingClientRect();
      return card.right>bounds.left&&card.left<bounds.right&&card.bottom>bounds.top&&card.top<bounds.bottom;
    });
    const recoveredCamera=await page.evaluate(()=>{
      const card=document.querySelector('.code-map-node[data-logical-node-id="project"]').getBoundingClientRect(),bounds=viewport.getBoundingClientRect();
      return {zoom:state.canvas.zoom,panX:state.canvas.panX,panY:state.canvas.panY,centerOffset:{x:Math.round(card.left+card.width/2-(bounds.left+bounds.width/2)),y:Math.round(card.top+card.height/2-(bounds.top+bounds.height/2))}};
    });
    if(Math.abs(recoveredCamera.centerOffset.x)>2||Math.abs(recoveredCamera.centerOffset.y)>2)throw new Error(`Off-screen camera was not centered: ${JSON.stringify(recoveredCamera)}`);

    const createInvoice=symbol("createInvoice");
    await page.evaluate(({filePath,symbolId})=>{
      codeMapEnsureExplorerPath(filePath);
      codeMapTreeSelectedFile=filePath;
      renderCodeMapRightPanels();
      codeMapCodeView="structure";codeMapCodeViewControl.value="structure";syncCodeMapProjectionControls();
      focusCodeMapTarget(symbolId,{camera:false,renderTree:true});
    },{filePath:createInvoice.filePath,symbolId:createInvoice.id});
    const structure=await page.evaluate(symbolId=>({
      path:codeMapFocusPath.slice(),
      selected:codeMapSelectedId,
      editorHidden:codeMapEditorWorkspace.hidden,
      levels:[...document.querySelectorAll(".code-map-code-level-title span")].map(item=>item.textContent.trim()),
      selectedVisible:Boolean(document.querySelector(`.code-map-node.selected[data-logical-node-id="${CSS.escape(symbolId)}"]`)),
      sameLevelRows:new Set([...document.querySelectorAll('.code-map-node[data-code-depth="2"]')].map(item=>item.style.top)).size,
      renderedNodes:document.querySelectorAll(".code-map-node").length
    }),createInvoice.id);
    if(structure.path.at(-1)!==createInvoice.id||!structure.editorHidden||!structure.selectedVisible||structure.levels.length<4||structure.sameLevelRows!==1||structure.renderedNodes>250)throw new Error(`Structure view mismatch: ${JSON.stringify(structure)}`);
    const decodedCode=await page.evaluate(async symbolId=>{
      const existing=await window.desktopAPI.codeMap.loadDescriptions(),filePath="src/services/payment.mjs",file=codeMapIndexCache.filesByPath.get(filePath),symbols=(codeMapIndexCache.symbolsByFile.get(filePath)||[]).filter(item=>item.id===symbolId||item.name==="calculateTotal"),symbolEntries={};
      for(const symbol of symbols)symbolEntries[symbol.id]={id:symbol.id,filePath,officialName:symbol.name,russianName:symbol.id===symbolId?"Создание счёта":"Расчёт суммы",description:symbol.id===symbolId?"Создаёт счёт и координирует расчёт итоговой суммы.":"Рассчитывает итоговую сумму заказа.",roleType:"business",confidence:"high",kind:symbol.kind};
      await window.desktopAPI.codeMap.saveDescriptions({...existing,folders:{...(existing.folders||{}),src:{path:"src",description:"Старое описание папки должно сохраниться."}},code:{generatedAt:new Date().toISOString(),modelId:"fixture",reasoningEffort:"low",files:{[filePath]:{path:filePath,officialName:file.name,russianName:"Обработка платежей",description:"Оркестрирует создание и сохранение счетов.",roleType:"business",confidence:"high"}},symbols:symbolEntries}});
      await refreshCodeMapDescriptions();focusCodeMapTarget(symbolId,{camera:false,renderTree:false});await new Promise(resolve=>requestAnimationFrame(resolve));
      setCodeMapDescriptionMode("code",{persist:false});const codeMode={heading:codeMapDescriptionModeHeading.textContent,selectedMode:codeMapDescriptionModeSelect.value,status:codeMapDescriptionsStatus.textContent};setCodeMapDescriptionMode("project",{persist:false});
      const card=document.querySelector(`.code-map-node[data-logical-node-id="${CSS.escape(symbolId)}"]`),style=getComputedStyle(card);
      return {title:card?.querySelector(".node-title")?.textContent,purpose:card?.querySelector(".code-map-semantic-purpose")?.textContent,role:card?.dataset.codePurposeRole,classes:card?.className,selected:card?.classList.contains("selected"),boxShadow:style.boxShadow,folderDescription:codeMapDescriptions.folders?.src?.description,codeMode};
    },createInvoice.id);
    if(decodedCode.title!=="Создание счёта"||!/координирует/.test(decodedCode.purpose||"")||decodedCode.role!=="business"||!decodedCode.classes?.includes("purpose-business")||!decodedCode.selected||decodedCode.boxShadow==="none"||decodedCode.folderDescription!=="Старое описание папки должно сохраниться."||decodedCode.codeMode.heading!=="Назначение элементов кода"||decodedCode.codeMode.selectedMode!=="code"||!/2 элементов/.test(decodedCode.codeMode.status||""))throw new Error(`Decoded code cards or independent description modes failed: ${JSON.stringify(decodedCode)}`);
    const structureReturnTarget=symbol("calculateTotal"),structureOrigin=await page.evaluate(()=>{
      state.canvas.zoom=.67;state.canvas.panX=-317;state.canvas.panY=204;updateTransform();
      return {path:codeMapFocusPath.slice(),selectedId:codeMapSelectedId,file:codeMapTreeSelectedFile,camera:{zoom:state.canvas.zoom,panX:state.canvas.panX,panY:state.canvas.panY},controls:{significance:!codeMapSignificanceLabel.hidden,direction:!codeMapCallDirectionLabel.hidden,scope:!codeMapDependencyScopeLabel.hidden,color:!codeMapColorModeLabel.hidden,relationsPresent:Boolean(document.getElementById("codeMapRelationsSection")),expansionPresent:Boolean(document.getElementById("codeMapExpansionPolicy"))}};
    });
    if(!structureOrigin.controls.significance||structureOrigin.controls.direction||structureOrigin.controls.scope||!structureOrigin.controls.color||structureOrigin.controls.relationsPresent||structureOrigin.controls.expansionPresent)throw new Error(`Structure controls were not reduced correctly: ${JSON.stringify(structureOrigin.controls)}`);
    await page.locator(`.code-map-node[data-logical-node-id="${exactAttribute(createInvoice.id)}"] [data-code-call-direction="outgoing"]`).click();
    await page.waitForFunction(()=>codeMapCodeView==="calls"&&Boolean(document.querySelector("[data-code-return-structure]")));
    await page.locator(`.code-map-node[data-logical-node-id="${exactAttribute(structureReturnTarget.id)}"]`).evaluate(element=>element.click());
    await page.waitForFunction(id=>codeMapCallPath.at(-1)===id,structureReturnTarget.id);
    await page.locator("[data-code-return-structure]").click();
    await page.waitForFunction(()=>codeMapCodeView==="structure"&&!codeMapStructureReturn);
    const structureReturn=await page.evaluate(()=>({path:codeMapFocusPath.slice(),selectedId:codeMapSelectedId,file:codeMapTreeSelectedFile,camera:{zoom:state.canvas.zoom,panX:state.canvas.panX,panY:state.canvas.panY},returnButton:Boolean(document.querySelector("[data-code-return-structure]")),controls:{significance:!codeMapSignificanceLabel.hidden,direction:!codeMapCallDirectionLabel.hidden,scope:!codeMapDependencyScopeLabel.hidden,color:!codeMapColorModeLabel.hidden}}));
    if(JSON.stringify(structureReturn.path)!==JSON.stringify(structureOrigin.path)||structureReturn.selectedId!==structureOrigin.selectedId||structureReturn.file!==structureOrigin.file||JSON.stringify(structureReturn.camera)!==JSON.stringify(structureOrigin.camera)||structureReturn.returnButton||!structureReturn.controls.significance||structureReturn.controls.direction||structureReturn.controls.scope||!structureReturn.controls.color)throw new Error(`Return to structure did not restore its exact origin: ${JSON.stringify({structureOrigin,structureReturn})}`);
    const wideLevel=await page.evaluate(()=>{
      const before={zoom:state.canvas.zoom,panX:state.canvas.panX,panY:state.canvas.panY};
      focusCodeMapTarget("folder:src/generated/deep/one/two",{camera:false,renderTree:false});
      const targetDepth=codeMapFocusPath.length, cards=[...document.querySelectorAll(`.code-map-node[data-code-depth="${targetDepth}"]`)];
      const tops=cards.map(item=>Number.parseFloat(item.style.top));
      const svg=document.getElementById("codeMapCanvasConnections");
      return {count:cards.length,firstEightSame:tops.slice(0,8).every(value=>value===tops[0]),ninthOnNextRow:tops.length>8&&tops[8]>tops[0],cameraUnchanged:before.zoom===state.canvas.zoom&&before.panX===state.canvas.panX&&before.panY===state.canvas.panY,worldHeight:Number(svg?.getAttribute("height")),viewBoxHeight:Number(svg?.getAttribute("viewBox")?.split(/\s+/).at(-1)),canvasHeight:Number.parseFloat(canvas.style.height)};
    });
    if(wideLevel.count<9||!wideLevel.firstEightSame||!wideLevel.ninthOnNextRow||!wideLevel.cameraUnchanged||wideLevel.worldHeight<=2300||wideLevel.worldHeight!==wideLevel.viewBoxHeight||wideLevel.worldHeight!==wideLevel.canvasHeight)throw new Error(`Eight-column semantic row or SVG world mismatch: ${JSON.stringify(wideLevel)}`);
    await page.waitForSelector('#codeMapCanvasConnections [data-code-bundle="level-connection"]',{state:"attached"});
    const connectionAlignment=await page.evaluate(()=>{
      const svg=document.getElementById("codeMapCanvasConnections"),bands=[...document.querySelectorAll(".code-map-code-level")],paths=[...svg.querySelectorAll('[data-code-bundle="level-connection"]')];let maxError=0;
      paths.forEach((path,index)=>{const start=path.getPointAtLength(0),end=path.getPointAtLength(path.getTotalLength()),previous=bands[index],current=bands[index+1],expectedStart=(Number.parseFloat(previous.style.top)||previous.offsetTop)+previous.offsetHeight,expectedEnd=Number.parseFloat(current.style.top)||current.offsetTop;maxError=Math.max(maxError,Math.abs(start.y-expectedStart),Math.abs(end.y-expectedEnd));});
      return {areas:bands.length,connections:paths.length,maxError,cardDrops:svg.querySelectorAll('[data-code-bundle="drop"]').length,trunks:svg.querySelectorAll('[data-code-bundle="trunk"]').length};
    });
    if(connectionAlignment.areas<4||connectionAlignment.connections!==connectionAlignment.areas-1||connectionAlignment.cardDrops!==0||connectionAlignment.trunks!==0||connectionAlignment.maxError>.01)throw new Error(`Structure levels were not connected area-to-area: ${JSON.stringify(connectionAlignment)}`);
    await page.evaluate(symbolId=>focusCodeMapTarget(symbolId,{camera:false,renderTree:true}),createInvoice.id);
    await page.locator("#fitView").click();
    const fitted=await page.evaluate(()=>{
      const bounds=viewport.getBoundingClientRect(),cards=[...document.querySelectorAll(".code-map-node")].map(item=>item.getBoundingClientRect());
      return {zoom:state.canvas.zoom,inside:cards.every(card=>card.left>=bounds.left-2&&card.right<=bounds.right+2&&card.top>=bounds.top-2&&card.bottom<=bounds.bottom+2)};
    });
    if(!fitted.inside)throw new Error(`Visible semantic levels did not fit the viewport: ${JSON.stringify(fitted)}`);
    await page.screenshot({path:path.join(output,"01-structure.png")});

    await page.locator("#codeMapCodeView").selectOption("file");
    await page.evaluate(symbolId=>focusCodeMapTarget(symbolId,{camera:false,renderTree:true}),createInvoice.id);
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const fileView=await page.evaluate(()=>({
      path:codeMapFileFocusPath.slice(),
      titles:[...document.querySelectorAll(".code-map-code-level-title span")].map(item=>item.textContent.trim()),
      folderCards:document.querySelectorAll('.code-map-node[data-code-kind="folder"]').length,
      symbolRows:document.querySelectorAll("[data-tree-symbol-id]").length,
      rootStyled:Boolean(document.querySelector(".code-map-node.code-map-file-root")),
      summary:document.querySelector(".code-map-node.code-map-file-root .code-map-file-summary")?.textContent||"",
      backButton:Boolean(document.querySelector("[data-code-file-back]")),
      structureButton:Boolean(document.querySelector("[data-code-return-file-structure]")),
      label:codeMapSignificanceLabelText.textContent,
      controls:{significance:!codeMapSignificanceLabel.hidden,direction:!codeMapCallDirectionLabel.hidden,scope:!codeMapDependencyScopeLabel.hidden,color:!codeMapColorModeLabel.hidden},
      connections:document.querySelectorAll('#codeMapCanvasConnections [data-code-bundle="drop"]').length
    }));
    if(!fileView.path[0]?.startsWith("file:")||fileView.path.at(-1)!==createInvoice.id||!fileView.titles[0]?.startsWith("Файл · payment.mjs")||fileView.titles[1]!=="Основные элементы файла"||fileView.folderCards!==0||fileView.symbolRows<6||!fileView.rootStyled||!fileView.summary.includes("javascript")||!fileView.backButton||!fileView.structureButton||fileView.label!=="Элементы"||!fileView.controls.significance||fileView.controls.direction||fileView.controls.scope||!fileView.controls.color||fileView.connections<2)throw new Error(`File view mismatch: ${JSON.stringify(fileView)}`);
    const fileCameraBefore=await page.evaluate(()=>({zoom:state.canvas.zoom,panX:state.canvas.panX,panY:state.canvas.panY}));
    const fileSibling=symbol("calculateTotal");await page.locator(`.code-map-node[data-logical-node-id="${exactAttribute(fileSibling.id)}"]`).evaluate(element=>element.click());
    await page.waitForFunction(id=>codeMapFileFocusPath.at(-1)===id,fileSibling.id);
    const fileCameraAfterSelection=await page.evaluate(()=>({zoom:state.canvas.zoom,panX:state.canvas.panX,panY:state.canvas.panY}));
    if(JSON.stringify(fileCameraBefore)!==JSON.stringify(fileCameraAfterSelection))throw new Error(`File selection moved the camera: ${JSON.stringify({fileCameraBefore,fileCameraAfterSelection})}`);
    await page.locator("[data-code-file-back]").click();await page.waitForFunction(()=>codeMapFileFocusPath.length===1);
    const fileBack=await page.evaluate(()=>({path:codeMapFileFocusPath.slice(),camera:{zoom:state.canvas.zoom,panX:state.canvas.panX,panY:state.canvas.panY},backButton:Boolean(document.querySelector("[data-code-file-back]"))}));
    if(fileBack.backButton||JSON.stringify(fileBack.camera)!==JSON.stringify(fileCameraBefore))throw new Error(`File back did not preserve the camera or root level: ${JSON.stringify(fileBack)}`);
    await page.evaluate(symbolId=>focusCodeMapTarget(symbolId,{camera:false,renderTree:true}),createInvoice.id);
    await page.screenshot({path:path.join(output,"02-file.png")});
    await page.locator("[data-code-return-file-structure]").click();await page.waitForFunction(id=>codeMapCodeView==="structure"&&codeMapFocusPath.at(-1)===id,createInvoice.id);
    const fileToStructure=await page.evaluate(()=>({view:codeMapCodeView,selectedId:codeMapSelectedId,label:codeMapSignificanceLabelText.textContent,structureButton:Boolean(document.querySelector("[data-code-return-file-structure]"))}));
    if(fileToStructure.view!=="structure"||fileToStructure.selectedId!==createInvoice.id||fileToStructure.label!=="Детализация"||fileToStructure.structureButton)throw new Error(`File view did not return to the matching structure card: ${JSON.stringify(fileToStructure)}`);

    await page.locator("#codeMapCodeView").selectOption("calls");
    await page.evaluate(symbolId=>focusCodeMapTarget(symbolId,{camera:false,renderTree:true}),createInvoice.id);
    const calculateTotal=symbol("calculateTotal"),saveInvoice=symbol("saveInvoice");
    const persistInvoice=symbol("persistInvoice");
    for(const target of [calculateTotal,saveInvoice]){
      await page.waitForSelector(`.code-map-node[data-logical-node-id="${exactAttribute(target.id)}"]`);
    }
    if(!indexSummary.edges.some(edge=>edge.type==="calls"&&edge.from===saveInvoice.id&&edge.to===persistInvoice.id))throw new Error(`Cross-file call was not indexed: ${saveInvoice.id} -> ${persistInvoice.id}`);
    const callsInitial=await page.evaluate(()=>({
      direction:codeMapCallDirection,
      editorHidden:codeMapEditorWorkspace.hidden,
      labels:[...document.querySelectorAll(".code-map-code-level-title span")].map(item=>item.textContent.trim()),
      controls:{significance:!codeMapSignificanceLabel.hidden,direction:!codeMapCallDirectionLabel.hidden,scope:!codeMapDependencyScopeLabel.hidden,color:!codeMapColorModeLabel.hidden}
    }));
    if(callsInitial.direction!=="outgoing"||!callsInitial.editorHidden||!callsInitial.labels.some(label=>label==="Вызывает")||!callsInitial.controls.significance||!callsInitial.controls.direction||callsInitial.controls.scope||!callsInitial.controls.color)throw new Error(`Outgoing calls mismatch: ${JSON.stringify(callsInitial)}`);
    await page.waitForFunction(()=>document.querySelectorAll('#codeMapCanvasConnections [data-code-bundle="drop"]').length>=2);
    const callConnections=await page.evaluate(()=>({drops:document.querySelectorAll('#codeMapCanvasConnections [data-code-bundle="drop"]').length,levelConnections:document.querySelectorAll('#codeMapCanvasConnections [data-code-bundle="level-connection"]').length}));
    if(callConnections.drops<2||callConnections.levelConnections!==0)throw new Error(`Call view lost precise card connections: ${JSON.stringify(callConnections)}`);
    await page.locator(`.code-map-node[data-logical-node-id="${exactAttribute(calculateTotal.id)}"]`).evaluate(element=>element.click());
    await page.waitForSelector(`.code-map-node[data-logical-node-id="${exactAttribute(symbol("applyTax").id)}"]`);
    const callPath=await page.evaluate(()=>codeMapCallPath.slice());
    if(callPath.at(-1)!==calculateTotal.id)throw new Error(`Call branch did not advance: ${JSON.stringify(callPath)}`);

    await page.locator("#codeMapCallDirection").selectOption("incoming");
    await page.evaluate(symbolId=>focusCodeMapTarget(symbolId,{camera:false,renderTree:true}),calculateTotal.id);
    await page.waitForSelector(`.code-map-node[data-logical-node-id="${exactAttribute(createInvoice.id)}"]`);
    await page.locator("#codeMapCallDirection").selectOption("both");
    const bothLabels=await page.locator(".code-map-code-level-title span").allTextContents();
    if(!bothLabels.includes("Вызывается из")||!bothLabels.includes("Вызывает")||!bothLabels.includes("Выбранная функция"))throw new Error(`Both-directions view mismatch: ${JSON.stringify(bothLabels)}`);

    await page.evaluate(ids=>{
      const significance=new Map([[ids.start,"supporting"],[ids.tiny,"trivial"],[ids.final,"supporting"]]);
      for(const item of codeMapDocument.symbols)if(significance.has(item.id))item.classification={...(item.classification||{}),significance:significance.get(item.id)};
      codeMapSignificanceFilter="supporting";codeMapSignificanceControl.value="supporting";
      codeMapCallDirection="outgoing";codeMapCallDirectionControl.value="outgoing";
      focusCodeMapTarget(ids.start,{camera:false,renderTree:true});
    },{start:symbol("startHidden").id,tiny:symbol("tinyHelper").id,final:symbol("finalStep").id});
    await page.waitForSelector(`.code-map-node[data-logical-node-id="${exactAttribute(symbol("finalStep").id)}"] .code-map-indirect-note`);
    if(await page.locator(`.code-map-node[data-logical-node-id="${exactAttribute(symbol("tinyHelper").id)}"]`).count())throw new Error("A trivial helper was rendered instead of being traversed invisibly.");

    await page.evaluate(symbolId=>focusCodeMapTarget(symbolId,{camera:false,renderTree:true}),symbol("recursive").id);
    await page.waitForSelector(".code-map-node.code-cycle-reference");
    await page.screenshot({path:path.join(output,"03-calls.png")});

    await page.locator("#codeMapCodeView").selectOption("dependencies");
    await page.locator("#codeMapDependencyScope").selectOption("files");
    await page.evaluate(filePath=>focusCodeMapTarget(filePath,{camera:false,renderTree:true}),createInvoice.filePath);
    const dependencies=await page.evaluate(()=>({
      focus:codeMapDependencyFocus,
      incoming:[...document.querySelectorAll('.code-map-node[data-code-relation-kind="incoming"]')].map(item=>item.dataset.logicalNodeId),
      outgoing:[...document.querySelectorAll('.code-map-node[data-code-relation-kind="dependency"][data-code-parent-id]')].filter(item=>item.dataset.codeParentId).map(item=>item.dataset.logicalNodeId),
      titles:[...document.querySelectorAll(".code-map-code-level-title span")].map(item=>item.textContent.trim()),
      nodes:document.querySelectorAll(".code-map-node").length
    }));
    if(!dependencies.incoming.includes("file:src/controllers/checkout.mjs")||!dependencies.outgoing.includes("file:src/storage.mjs")||dependencies.nodes>250)throw new Error(`Dependency neighborhood mismatch: ${JSON.stringify(dependencies)}`);
    await page.locator('.code-map-node[data-logical-node-id="file:src/storage.mjs"]').evaluate(element=>element.click());
    const dependencyForward=await page.evaluate(()=>({focus:codeMapDependencyFocus,history:codeMapDependencyHistory.slice(),crumbs:document.querySelectorAll("[data-code-focus-id]").length}));
    if(dependencyForward.focus!=="file:src/storage.mjs"||dependencyForward.history.at(-1)!=="file:src/services/payment.mjs"||dependencyForward.crumbs<2)throw new Error(`Dependency history mismatch: ${JSON.stringify(dependencyForward)}`);
    await page.locator('[data-code-focus-id="file:src/services/payment.mjs"]').click();
    const dependencyBack=await page.evaluate(()=>({focus:codeMapDependencyFocus,history:codeMapDependencyHistory.slice()}));
    if(dependencyBack.focus!=="file:src/services/payment.mjs"||dependencyBack.history.length!==0)throw new Error(`Dependency breadcrumb did not return: ${JSON.stringify(dependencyBack)}`);
    const dependencyControls=await page.evaluate(()=>({significance:!codeMapSignificanceLabel.hidden,direction:!codeMapCallDirectionLabel.hidden,scope:!codeMapDependencyScopeLabel.hidden,color:!codeMapColorModeLabel.hidden}));
    if(dependencyControls.significance||dependencyControls.direction||!dependencyControls.scope||!dependencyControls.color)throw new Error(`Dependency controls were not reduced correctly: ${JSON.stringify(dependencyControls)}`);
    await page.locator("#codeMapDependencyScope").selectOption("folders");
    await page.evaluate(()=>focusCodeMapTarget("src/services/payment.mjs",{camera:false,renderTree:false}));
    const folderDependencies=await page.evaluate(()=>({focus:codeMapDependencyFocus,incoming:[...document.querySelectorAll('.code-map-node[data-code-relation-kind="incoming"]')].map(item=>item.dataset.logicalNodeId),outgoing:[...document.querySelectorAll('.code-map-node[data-code-relation-kind="dependency"][data-code-parent-id]:not([data-code-parent-id=""])')].map(item=>item.dataset.logicalNodeId)}));
    if(folderDependencies.focus!=="dep-folder:src/services"||!folderDependencies.incoming.includes("dep-folder:src/controllers")||!folderDependencies.outgoing.includes("dep-folder:src"))throw new Error(`Folder dependency scope mismatch: ${JSON.stringify(folderDependencies)}`);
    await page.screenshot({path:path.join(output,"04-dependencies.png")});

    await page.locator("#codeMapCodeView").selectOption("impact");
    await page.locator("#codeMapDependencyScope").selectOption("files");
    await page.evaluate(()=>focusCodeMapTarget("src/storage.mjs",{camera:false,renderTree:false}));
    await page.waitForFunction(()=>document.querySelectorAll('#codeMapCanvasConnections [data-code-bundle="level-connection"]').length>=2);
    const impact=await page.evaluate(()=>( {titles:[...document.querySelectorAll(".code-map-code-level-title span")].map(item=>item.textContent.trim()),ids:[...document.querySelectorAll(".code-map-node")].map(item=>item.dataset.logicalNodeId),levelConnections:document.querySelectorAll('#codeMapCanvasConnections [data-code-bundle="level-connection"]').length,controls:{significance:!codeMapSignificanceLabel.hidden,direction:!codeMapCallDirectionLabel.hidden,scope:!codeMapDependencyScopeLabel.hidden,color:!codeMapColorModeLabel.hidden}}));
    if(!impact.titles.includes("Затронется напрямую")||!impact.titles.some(title=>title.includes("2 шага"))||!impact.ids.includes("file:src/services/payment.mjs")||!impact.ids.includes("file:src/controllers/checkout.mjs")||impact.levelConnections<2||impact.controls.significance||impact.controls.direction||!impact.controls.scope||!impact.controls.color)throw new Error(`Impact analysis mismatch: ${JSON.stringify(impact)}`);
    await page.screenshot({path:path.join(output,"05-impact.png")});

    await page.locator("#codeMapCodeView").selectOption("cycles");
    await page.locator("#codeMapDependencyScope").selectOption("files");
    await page.waitForFunction(()=>document.querySelectorAll(".code-map-node.code-cycle-node").length>=2);
    await page.waitForFunction(()=>document.querySelectorAll('#codeMapCanvasConnections [data-code-bundle="cycle-edge"]').length>=2);
    const cycles=await page.evaluate(()=>( {titles:[...document.querySelectorAll(".code-map-code-level-title span")].map(item=>item.textContent.trim()),ids:[...document.querySelectorAll(".code-map-node.code-cycle-node")].map(item=>item.dataset.logicalNodeId),edges:document.querySelectorAll('#codeMapCanvasConnections [data-code-bundle="cycle-edge"]').length,controls:{significance:!codeMapSignificanceLabel.hidden,direction:!codeMapCallDirectionLabel.hidden,scope:!codeMapDependencyScopeLabel.hidden,color:!codeMapColorModeLabel.hidden}}));
    if(!cycles.ids.includes("file:src/cycle/alpha.mjs")||!cycles.ids.includes("file:src/cycle/beta.mjs")||cycles.edges<2||cycles.controls.significance||cycles.controls.direction||!cycles.controls.scope||!cycles.controls.color)throw new Error(`Dependency cycles mismatch: ${JSON.stringify(cycles)}`);
    await page.screenshot({path:path.join(output,"06-cycles.png")});

    await page.locator("#codeMapCodeView").selectOption("structure");
    await page.evaluate(symbolId=>focusCodeMapTarget(symbolId,{camera:false,renderTree:true}),createInvoice.id);
    const editorButton=page.locator(`.code-map-node[data-logical-node-id="${exactAttribute(createInvoice.id)}"] [data-code-action="open-editor"]`).first();
    await editorButton.evaluate(button=>button.click());
    await page.waitForSelector("#codeMapEditorWorkspace:not([hidden])");
    await page.locator("#codeMapEditorBack").click();
    await page.waitForFunction(()=>codeMapEditorWorkspace.hidden);
    const treeSymbol=page.locator(`[data-tree-symbol-id="${exactAttribute(createInvoice.id)}"]`).first();
    await treeSymbol.click();
    if(!(await page.evaluate(()=>codeMapEditorWorkspace.hidden)))throw new Error("A single tree click opened the editor.");
    await treeSymbol.dblclick();
    await page.waitForSelector("#codeMapEditorWorkspace:not([hidden])");

    if(errors.length)throw new Error(`Renderer errors:\n${errors.join("\n\n")}`);
    const report={ok:true,packaged:Boolean(packaged),fixture,index:{files:indexSummary.files.length,symbols:indexSummary.symbols.length,edges:indexSummary.edges.length,elapsedMs:indexSummary.elapsedMs},camera:{recovered:recoveredCamera,fitted},structure:{...structure,decodedCode,returnToOrigin:structureReturn,wideLevel,connectionAlignment},fileView:{...fileView,back:fileBack,toStructure:fileToStructure},calls:{initial:callsInitial,path:callPath,bothLabels},dependencies:{...dependencies,forward:dependencyForward,back:dependencyBack,controls:dependencyControls,folders:folderDependencies},impact,cycles,output};
    await fs.writeFile(path.join(output,packaged?"stable-report.json":"report.json"),JSON.stringify(report,null,2),"utf8");
    process.stdout.write(`${JSON.stringify(report,null,2)}\n`);
  }finally{
    await application.close();
    await fs.rm(fixture,{recursive:true,force:true});
  }
}

main().catch(error=>{
  process.stderr.write(`${error.stack||error.message}\n`);
  process.exitCode=1;
});
