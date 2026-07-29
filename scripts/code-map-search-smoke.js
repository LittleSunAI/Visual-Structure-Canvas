"use strict";

const path=require("path");
const os=require("os");
const fs=require("fs/promises");
const {_electron:electron}=require("playwright-core");

async function createFixture(){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"vsc-code-map-search-"));
  await fs.mkdir(path.join(root,"src"),{recursive:true});
  await fs.mkdir(path.join(root,"docs"),{recursive:true});
  await fs.writeFile(path.join(root,"src","payment-engine.js"),"export function createInvoice(total){ return {total}; }\n","utf8");
  await fs.writeFile(path.join(root,"src","profile.js"),"export function profile(name){ return {name}; }\n","utf8");
  await fs.writeFile(path.join(root,"docs","manual.md"),"# Руководство\n","utf8");
  await fs.mkdir(path.join(root,"bulk"),{recursive:true});
  await Promise.all(Array.from({length:600},(_,index)=>fs.writeFile(path.join(root,"bulk",`untranscribed-${index}.txt`),`Fixture ${index}\n`,"utf8")));
  return root;
}

async function main(){
  const appRoot=path.resolve(__dirname,"..");
  const fixture=await createFixture();
  const executable=process.env.VSC_SEARCH_EXECUTABLE||"";
  const env={...process.env,VSC_UI_AUTOMATION:"1"};delete env.ELECTRON_RUN_AS_NODE;
  const app=await electron.launch({executablePath:executable||require("electron"),args:executable?[]:[appRoot],cwd:executable?path.dirname(executable):appRoot,env});
  const page=await app.firstWindow(),errors=[];
  page.on("pageerror",error=>errors.push(error.stack||error.message));
  try{
    await page.setViewportSize({width:1440,height:900});
    await page.waitForFunction(()=>Boolean(window.desktopAPI?.tasks?.connectProject));
    await page.evaluate(async projectRoot=>{
      const result=await window.desktopAPI.tasks.connectProject(projectRoot);
      activeProjectPath=result.projectRoot;
      setWorkspaceView("code");
      await refreshCodeMapStatus();
      await refreshCodeMapDescriptions();
      codeMapProjection="folders";codeMapProjectionControl.value="folders";
      codeMapFolderProjection.rootMode="folder";codeMapFolderProjection.rootPath="docs";codeMapFolderProjection.needsFit=true;
      syncCodeMapProjectionControls();renderCodeMapCanvas();
      state.canvas.zoom=.74;state.canvas.panX=123;state.canvas.panY=-87;updateTransform();
    },fixture);
    await page.waitForSelector("[data-code-node-id='folder-file:docs/manual.md']");
    await page.waitForTimeout(700);
    await page.evaluate(()=>{
      codeMapDescriptions.files["src/payment-engine.js"]={officialName:"Payment Engine",russianName:"Платёжный модуль",description:"Создаёт счета и обрабатывает итоговую сумму заказа.",responsibilities:["Работа со счетами"]};
      codeMapDescriptions.folders.docs={officialName:"Documents",russianName:"Документы",description:"Хранилище руководств и пользовательской документации.",responsibilities:["Руководства"]};
      const symbol=codeMapDocument.symbols.find(item=>item.name==="createInvoice");
      codeMapDescriptions.code={generatedAt:new Date().toISOString(),modelId:"fixture",reasoningEffort:"low",files:{},symbols:{[symbol.id]:{id:symbol.id,filePath:symbol.filePath,officialName:symbol.name,russianName:"Создание счёта",description:"Оформляет новый счёт по итоговой сумме.",roleType:"business",confidence:"high",kind:symbol.kind}}};
      codeMapDescriptionSearchIndex={descriptions:null,tree:null,document:null,domain:null,entries:[]};
      renderCodeMapCanvas();
    });

    const collapsed=await page.evaluate(()=>({
      presentationHidden:codeMapPresentationBody.hidden,
      descriptionHidden:codeMapDescriptionBody.hidden,
      presentationExpanded:codeMapPresentationToggle.getAttribute("aria-expanded"),
      descriptionExpanded:codeMapDescriptionToggle.getAttribute("aria-expanded")
    }));
    if(!collapsed.presentationHidden||!collapsed.descriptionHidden||collapsed.presentationExpanded!=="false"||collapsed.descriptionExpanded!=="false")throw new Error(`Sidebar sections are not collapsed by default: ${JSON.stringify(collapsed)}`);
    await page.locator("#codeMapPresentationToggle").click();
    await page.locator("#codeMapDescriptionToggle").click();
    if(await page.locator("#codeMapPresentationBody").isHidden()||await page.locator("#codeMapDescriptionBody").isHidden())throw new Error("Collapsed sidebar sections did not open.");

    const beforeSearch=await page.evaluate(()=>({projection:codeMapProjection,root:codeMapFolderProjection.rootPath,zoom:state.canvas.zoom,panX:state.canvas.panX,panY:state.canvas.panY}));
    await page.locator("#codeMapSearchInput").fill("счета");
    await page.locator("#codeMapSearchRun").click();
    await page.waitForTimeout(300);
    const searchDebug=await page.evaluate(()=>({active:codeMapFolderSearch.active,query:codeMapFolderSearch.query,total:codeMapFolderSearch.total,results:codeMapFolderSearch.results.map(item=>({kind:item.kind,path:item.path||item.filePath,name:item.name,description:item.description})),decodedIndex:codeMapDecodedSearchEntries().length,cards:[...document.querySelectorAll(".code-map-folder-node")].map(item=>item.dataset.codeNodeId),errors:document.getElementById("toast")?.textContent}));
    if(searchDebug.decodedIndex!==2||!searchDebug.cards.includes("folder-file:src/payment-engine.js"))throw new Error(`Description-only search did not render its match: ${JSON.stringify({searchDebug,errors})}`);
    const fileSearch=await page.evaluate(()=>({
      active:codeMapFolderSearch.active,
      query:codeMapFolderSearch.query,
      count:codeMapFolderSearch.total,
      leftResults:document.querySelectorAll("#codeMapSearchResults .code-map-search-result").length,
      canvasResults:document.querySelectorAll(".code-map-folder-node.search-result").length,
      banner:Boolean(document.querySelector("[data-close-code-map-search]")),
      cardClose:Boolean(document.querySelector("[data-code-node-id='folder-root:search'] [data-folder-action='close-search']")),
      leftClose:!codeMapSearchClose.hidden,
      resizeVisible:[...document.querySelectorAll(".code-map-folder-area-resize")].some(item=>!item.hidden)
    }));
    if(!fileSearch.active||fileSearch.query!=="счета"||fileSearch.count!==1||fileSearch.leftResults!==1||fileSearch.canvasResults!==1||!fileSearch.banner||!fileSearch.cardClose||!fileSearch.leftClose||fileSearch.resizeVisible)throw new Error(`Search mode is incomplete: ${JSON.stringify(fileSearch)}`);
    const selectionStarted=Date.now();
    await page.locator("#codeMapSearchResults [data-code-map-search-kind='file']").click();
    const selectionElapsedMs=Date.now()-selectionStarted;
    const selectedFile=await page.evaluate(()=>({active:codeMapFolderSearch.active,editorHidden:codeMapEditorWorkspace.hidden,canvasResult:Boolean(document.querySelector("[data-code-node-id='folder-file:src/payment-engine.js']")),selected:document.querySelector("[data-code-node-id='folder-file:src/payment-engine.js']")?.classList.contains("selected"),details:codeMapDetailsContent.textContent}));
    if(selectionElapsedMs>1500||!selectedFile.active||!selectedFile.editorHidden||!selectedFile.canvasResult||!selectedFile.selected||!selectedFile.details.includes("Создаёт счета"))throw new Error(`Selecting a result rebuilt or replaced the search canvas: ${JSON.stringify({selectionElapsedMs,selectedFile})}`);
    const output=path.join(appRoot,"artifacts","screenshots","code-map-search");
    await fs.mkdir(output,{recursive:true});
    await page.screenshot({path:path.join(output,"01-search-results.png"),fullPage:false});

    await page.locator("#codeMapSearchClose").click();
    const restored=await page.evaluate(()=>({active:codeMapFolderSearch.active,projection:codeMapProjection,root:codeMapFolderProjection.rootPath,zoom:state.canvas.zoom,panX:state.canvas.panX,panY:state.canvas.panY,query:codeMapSearchInput.value}));
    if(restored.active||restored.projection!==beforeSearch.projection||restored.root!==beforeSearch.root||restored.query||Math.abs(restored.zoom-beforeSearch.zoom)>.001||Math.abs(restored.panX-beforeSearch.panX)>.001||Math.abs(restored.panY-beforeSearch.panY)>.001)throw new Error(`Closing search did not restore navigation and camera: ${JSON.stringify({beforeSearch,restored})}`);

    const decodeModeBefore=await page.evaluate(()=>codeMapDescriptionMode);
    await page.locator("#codeMapSearchDomainCode").click();
    await page.locator("#codeMapSearchInput").fill("оформляет");
    await page.locator("#codeMapSearchRun").click();
    await page.waitForSelector("#codeMapSearchResults [data-code-map-search-kind='symbol']");
    const codeSearch=await page.evaluate(()=>( {domain:codeMapSearchDomain,descriptionMode:codeMapDescriptionMode,total:codeMapFolderSearch.total,symbolCards:document.querySelectorAll('.code-map-folder-node[data-code-kind="symbol"]').length,placeholder:codeMapSearchInput.placeholder,status:codeMapSearchStatus.textContent}));
    if(codeSearch.domain!=="code"||codeSearch.descriptionMode!==decodeModeBefore||codeSearch.total!==1||codeSearch.symbolCards!==1||!/назначение кода/i.test(codeSearch.placeholder+codeSearch.status))throw new Error(`Code-description search or mode independence failed: ${JSON.stringify({decodeModeBefore,codeSearch})}`);
    await page.locator("#codeMapSearchResults [data-code-map-search-kind='symbol']").click();
    const selectedCode=await page.evaluate(()=>( {selectedId:codeMapSelectedId,details:codeMapDetailsContent.textContent}));
    if(!selectedCode.selectedId||!selectedCode.details.includes("createInvoice"))throw new Error(`Code search did not select the decoded symbol: ${JSON.stringify(selectedCode)}`);
    await page.locator("#codeMapSearchClose").click();
    await page.locator("#codeMapSearchDomainProject").click();

    await page.locator("#codeMapSearchInput").fill("руководств");
    await page.locator("#codeMapSearchRun").click();
    await page.waitForSelector("#codeMapSearchResults [data-code-map-search-kind='folder'][data-code-map-search-path='docs']");
    await page.locator("#codeMapSearchResults [data-code-map-search-kind='folder'][data-code-map-search-path='docs']").click();
    await page.waitForFunction(()=>codeMapFolderSearch.active&&codeMapFolderProjection.selectedPath==="docs"&&codeMapEditorWorkspace.hidden);
    await page.locator("[data-code-open-folder='docs']").click();
    await page.waitForFunction(()=>!codeMapFolderSearch.active&&codeMapFolderProjection.rootPath==="docs");

    await page.locator("#codeMapSearchInput").fill("profile.js");
    await page.locator("#codeMapSearchRun").click();
    await page.waitForFunction(()=>codeMapFolderSearch.active&&codeMapFolderSearch.total===0);
    await page.locator("#codeMapSearchClose").click();

    await page.locator("#codeMapPresentationToggle").click();
    await page.locator("#codeMapDescriptionToggle").click();
    await page.evaluate(()=>{
      for(let index=0;index<50;index++){
        codeMapDescriptions.files[`bulk/untranscribed-${index}.txt`]={officialName:`Scroll Result ${index+1}`,russianName:`Результат прокрутки ${index+1}`,description:"Расшифрованный элемент для проверки длинного списка поиска.",responsibilities:[]};
      }
      codeMapDescriptionSearchIndex={descriptions:null,tree:null,document:null,domain:null,entries:[]};
    });
    await page.locator("#codeMapSearchInput").fill("scroll result");
    await page.locator("#codeMapSearchRun").click();
    await page.waitForFunction(()=>codeMapFolderSearch.active&&codeMapFolderSearch.total===50);
    const scrollLayout=await page.evaluate(()=>{
      const sidebar=document.getElementById("codeMapSidebar").getBoundingClientRect();
      const section=document.getElementById("codeMapSearchSection").getBoundingClientRect();
      const results=document.getElementById("codeMapSearchResults");
      const list=results.getBoundingClientRect();
      return {sectionBottomGap:Math.abs(sidebar.bottom-section.bottom),listBottomGap:Math.abs(sidebar.bottom-list.bottom),clientHeight:results.clientHeight,scrollHeight:results.scrollHeight,overflowY:getComputedStyle(results).overflowY};
    });
    if(scrollLayout.sectionBottomGap>1||scrollLayout.listBottomGap>12||scrollLayout.scrollHeight<=scrollLayout.clientHeight||scrollLayout.overflowY!=="auto")throw new Error(`Search result list does not fill and scroll inside the sidebar: ${JSON.stringify(scrollLayout)}`);
    await page.screenshot({path:path.join(output,"02-long-results-scroll.png"),fullPage:false});
    await page.locator("#codeMapSearchClose").click();

    await page.locator("#codeMapSearchInput").fill("payment");
    await page.locator("#codeMapSearchRun").click();
    await page.locator("[data-code-node-id='folder-root:search'] [data-folder-action='close-search']").click();
    await page.waitForFunction(()=>!codeMapFolderSearch.active);
    const rightSearchPerf=await page.evaluate(async()=>{
      const base=codeMapDocument.symbols.filter(item=>item.kind==="file"),synthetic=[];
      for(let index=0;index<50000;index++){const fileIndex=index%600,filePath=`bulk/untranscribed-${fileIndex}.txt`;synthetic.push({id:`fixture:${index}`,kind:"function",name:`fixture${index}`,qualifiedName:`fixture${index}`,fileId:`file:${filePath}`,filePath,language:"javascript",parentId:null,classification:{significance:"supporting"}});}
      codeMapDocument={...codeMapDocument,symbols:[...base,...synthetic]};buildCodeMapIndexCache();codeMapFileTreeCache={tree:null,document:null,root:null,symbolCounts:new Map()};codeMapTreeSelectedFile="bulk/untranscribed-599.txt";codeMapExplorerExpanded.add("bulk");renderCodeMapFileTree();
      const input=codeMapFileSearch,start=performance.now();let heartbeat=0;setTimeout(()=>{heartbeat=performance.now()-start;},0);input.value="untranscribed";input.dispatchEvent(new Event("input",{bubbles:true}));
      while(codeMapFileSearchTimer)await new Promise(resolve=>setTimeout(resolve,20));await new Promise(resolve=>requestAnimationFrame(resolve));
      const elapsed=performance.now()-start,rows=codeMapFileTree.querySelectorAll("[data-tree-file]").length,symbolRowsDuringQuery=codeMapFileTree.querySelectorAll("[data-tree-symbol-id]").length,limited=/Показаны первые 300/.test(codeMapFileTree.textContent);
      input.value="";input.dispatchEvent(new Event("input",{bubbles:true}));while(codeMapFileSearchTimer)await new Promise(resolve=>setTimeout(resolve,20));await new Promise(resolve=>requestAnimationFrame(resolve));
      return {elapsed:Math.round(elapsed),heartbeat:Math.round(heartbeat),rows,symbolRowsDuringQuery,limited,symbolRowsAfterClear:codeMapFileTree.querySelectorAll("[data-tree-symbol-id]").length};
    });
    if(rightSearchPerf.elapsed>900||rightSearchPerf.heartbeat>250||rightSearchPerf.rows>300||rightSearchPerf.symbolRowsDuringQuery!==0||!rightSearchPerf.limited||rightSearchPerf.symbolRowsAfterClear>160)throw new Error(`Right project search is not responsive or bounded: ${JSON.stringify(rightSearchPerf)}`);
    if(errors.length)throw new Error(`Renderer errors:\n${errors.join("\n")}`);
    process.stdout.write(JSON.stringify({ok:true,fixture,beforeSearch,fileSearch,selectionElapsedMs,selectedFile,restored,codeSearch,selectedCode,scrollLayout,rightSearchPerf,output},null,2)+"\n");
  }finally{
    await app.close();
    await fs.rm(fixture,{recursive:true,force:true});
  }
}

main().catch(error=>{process.stderr.write(`${error.stack||error.message}\n`);process.exitCode=1;});
