const path=require("path");
const fs=require("fs/promises");
const { _electron:electron }=require("playwright-core");

function stamp(){return new Date().toISOString().replace(/[:.]/g,"-");}
function fileFingerprint(entry){return `${entry.path}|${entry.size||0}|${entry.mtimeMs||0}`;}

async function main(){
  const applicationRoot=path.resolve(__dirname,"..");
  const projectRoot=path.join(applicationRoot,"artifacts","description-job-smoke",`project-${stamp()}`);
  const screenshotRoot=path.join(projectRoot,"screenshots");
  await fs.mkdir(path.join(projectRoot,"src"),{recursive:true});
  await fs.mkdir(path.join(projectRoot,"features"),{recursive:true});
  await fs.mkdir(path.join(projectRoot,"РАЗРАБОТКА"),{recursive:true});
  await fs.mkdir(screenshotRoot,{recursive:true});
  await fs.writeFile(path.join(projectRoot,"src","calculator.mjs"),"export function add(left,right){ return left+right; }\nexport function multiply(left,right){ return left*right; }\n","utf8");
  await fs.writeFile(path.join(projectRoot,"features","report.mjs"),"import { readFile } from 'node:fs/promises';\nimport { add } from '../src/calculator.mjs';\nexport async function report(file){ return add((await readFile(file,'utf8')).length,1); }\n","utf8");
  await fs.writeFile(path.join(projectRoot,"src","delete-via-ui.txt"),"temporary deletion fixture\n","utf8");
  await fs.writeFile(path.join(projectRoot,"README.md"),"# Smoke calculator\n","utf8");
  const env={...process.env,VSC_UI_AUTOMATION:"1"};delete env.ELECTRON_RUN_AS_NODE;
  const application=await electron.launch({executablePath:require("electron"),args:[applicationRoot],cwd:applicationRoot,env});
  const page=await application.firstWindow();
  const errors=[];page.on("pageerror",error=>errors.push(error.stack||error.message));
  try{
    await page.waitForFunction(()=>Boolean(window.desktopAPI?.codeMap?.saveDescriptions));
    await page.exposeFunction("addExternalFolderRefreshFixture",async()=>{
      await fs.mkdir(path.join(projectRoot,"external-folder-refresh"),{recursive:true});
      await fs.writeFile(path.join(projectRoot,"external-folder-refresh","added-after-open.txt"),"project tree refresh fixture\n","utf8");
    });
    await page.exposeFunction("removeExternalFolderRefreshFixture",async()=>{
      await fs.rm(path.join(projectRoot,"external-folder-refresh"),{recursive:true,force:true});
    });
    const mapResult=await page.evaluate(async root=>{
      const connected=await window.desktopAPI.tasks.connectProject(root);
      activeProjectPath=connected.projectRoot;setWorkspaceView("code");await refreshCodeMapStatus();
      if(!codeMapDocument?.symbols?.length)await scanCodeMap();
      const tree=await window.desktopAPI.codeMap.projectTree();
      codeMapProjection="folders";codeMapProjectionControl.value="folders";setCodeMapFolderRoot("");
      await new Promise(resolve=>setTimeout(resolve,80));
      const foldersBeforeExternalRefresh=codeMapFolderRefreshMetrics().folders;
      await window.addExternalFolderRefreshFixture();
      await refreshCodeMapFolders();
      const refreshedFolder=[...document.querySelectorAll(".code-map-folder-node")].find(item=>item.dataset.codeNodeId==="folder:external-folder-refresh");
      const refreshedRoot=document.querySelector(".code-map-folder-node.folder-root");
      const externalRefresh={
        exists:Boolean((codeMapProjectTree?.entries||[]).find(item=>item.path==="external-folder-refresh/added-after-open.txt")),
        foldersBefore:foldersBeforeExternalRefresh,
        foldersAfter:codeMapFolderRefreshMetrics().folders,
        sidebar:codeMapSidebarMetrics?.textContent||"",
        card:refreshedFolder?.querySelector(".node-title")?.textContent||"",
        rootMeta:refreshedRoot?.querySelector(".code-map-folder-meta")?.textContent||"",
        toastError:document.getElementById("toast")?.classList.contains("error")||false
      };
      await window.removeExternalFolderRefreshFixture();
      const staleFolderOpened=await openCodeMapFolder("external-folder-refresh");
      const staleFolderNavigation={
        opened:staleFolderOpened,
        stillInTree:Boolean((codeMapProjectTree?.entries||[]).find(item=>item.path==="external-folder-refresh")),
        stillOnCanvas:Boolean(document.querySelector('[data-code-node-id="folder:external-folder-refresh"]'))
      };
      const translatedFolder=[...document.querySelectorAll(".code-map-folder-node")].find(item=>item.dataset.codeNodeId==="folder:РАЗРАБОТКА");
      const folderNaming={title:translatedFolder?.querySelector(".node-title")?.textContent,subtitle:translatedFolder?.querySelector(".node-category")?.textContent};
      const file=tree.entries.find(item=>item.path==="src/calculator.mjs");
      const childFiles=tree.entries.filter(item=>item.type==="file"&&item.path.startsWith("src/")).map(item=>`${item.path}|${item.size||0}|${item.mtimeMs||0}`).sort();
      await window.desktopAPI.codeMap.saveDescriptions({generatedAt:new Date().toISOString(),modelId:"smoke",reasoningEffort:"low",folders:{src:{path:"src",officialName:"src",russianName:"Исходный код",description:"Папка содержит исходный код небольшого калькулятора. Здесь находятся экспортируемые математические функции. Файл используется для проверки карты кода.",responsibilities:["Хранит код","Содержит функции"],fingerprint:`src|${childFiles.join("|")}`}},files:{"src/calculator.mjs":{path:"src/calculator.mjs",officialName:"calculator.mjs",russianName:"Калькулятор",description:"Модуль реализует базовые математические операции. Он экспортирует сложение и умножение. Модуль не имеет побочных эффектов.",responsibilities:["Складывает числа","Умножает числа"],fingerprint:`${file.path}|${file.size||0}|${file.mtimeMs||0}`}},jobs:{}});
      await refreshCodeMapProjectTree();await refreshCodeMapDescriptions();
      codeMapProjection="folders";codeMapProjectionControl.value="folders";setCodeMapFolderRoot("src");
      await new Promise(resolve=>setTimeout(resolve,120));
      const indexBeforeFolderRefresh=codeMapDocument;
      await refreshCodeMapFolders();
      const folderRefresh={keptCodeIndex:codeMapDocument===indexBeforeFolderRefresh,mode:codeMapProjection,button:codeMapCanvasRescan.textContent};
      codeMapTreeSelectedFile=null;codeMapSelectedId=null;codeMapFolderProjection.selectedPath="src";renderCodeMapFolderDetails("src");setCodeMapRightTab("relations");
      const folderRelations={
        title:codeMapRelationsContent.querySelector("h3")?.textContent||"",
        sections:[...codeMapRelationsContent.querySelectorAll(".code-map-panel-section h4")].map(item=>item.textContent),
        relatedFolders:[...codeMapRelationsContent.querySelectorAll("[data-code-relation-folder]")].map(item=>item.dataset.codeRelationFolder),
        examples:[...codeMapRelationsContent.querySelectorAll("[data-code-relation-file]")].map(item=>item.dataset.codeRelationFile),
        canvasLines:canvas.querySelectorAll("#codeMapCanvasConnections .connection-path").length
      };
      const relationFolderButton=codeMapRelationsContent.querySelector('[data-code-relation-folder="features"]');
      relationFolderButton?.click();await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      const relationFolderNavigation={button:Boolean(relationFolderButton),selected:codeMapFolderProjection.selectedPath,treeFile:codeMapTreeSelectedFile,tab:codeMapRightTab,canvasLines:canvas.querySelectorAll("#codeMapCanvasConnections .connection-path").length};
      const externalRelations={text:codeMapRelationsContent.textContent,externalCount:codeMapRelationsContent.querySelectorAll(".code-map-relation-external").length};
      selectCodeMapTreeFile("src/calculator.mjs",{renderTree:false,renderCanvas:false});setCodeMapRightTab("relations");
      const fileRelations={
        title:codeMapRelationsContent.querySelector("h3")?.textContent||"",
        relatedFiles:[...codeMapRelationsContent.querySelectorAll(".code-map-relation-target[data-code-relation-file]")].map(item=>item.dataset.codeRelationFile),
        text:codeMapRelationsContent.textContent
      };
      const relationFileButton=codeMapRelationsContent.querySelector('[data-code-relation-file="features/report.mjs"]');
      relationFileButton?.click();await new Promise(resolve=>setTimeout(resolve,120));
      const relationNavigation={folder:relationFolderNavigation,file:{button:Boolean(relationFileButton),opened:codeMapActiveFile==="features/report.mjs"}};
      clearCodeMapEditor();codeMapFolderProjection.selectedPath="src";codeMapTreeSelectedFile=null;codeMapSelectedId=null;renderCodeMapCanvas();renderCodeMapFolderDetails("src");
      const relationUi={folder:folderRelations,file:fileRelations,external:externalRelations,navigation:relationNavigation};
      const card=[...document.querySelectorAll(".code-map-folder-node")].find(item=>item.dataset.codeNodeId==="folder-file:src/calculator.mjs");
      const before={title:card?.querySelector(".node-title")?.textContent,status:card?.querySelector(".code-map-description-status")?.textContent,description:card?.querySelector(".code-map-folder-description")?.textContent,ports:[...(card?.querySelectorAll(".port")||[])].map(port=>port.dataset.port)};
      const source=await window.desktopAPI.codeMap.readSourceFile("src/calculator.mjs");
      await window.desktopAPI.codeMap.saveSourceFile({relativePath:"src/calculator.mjs",content:`${source.content}\nexport function square(value){ return value*value; }\n`,expectedHash:source.hash});
      await refreshCodeMapProjectTree();await refreshCodeMapDescriptions();renderCodeMapCanvas();
      const changed=[...document.querySelectorAll(".code-map-folder-node")].find(item=>item.dataset.codeNodeId==="folder-file:src/calculator.mjs");
      const after={status:changed?.querySelector(".code-map-description-status")?.textContent,classes:changed?.className};
      const originalInterfaceSettings={...interfaceSettings};
      const standardCardSize=changed?{width:changed.offsetWidth,height:changed.offsetHeight}:null;
      applyInterfaceSettings({...originalInterfaceSettings,cardTextSize:"extra"});
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      const largeCard=[...document.querySelectorAll(".code-map-folder-node")].find(item=>item.dataset.codeNodeId==="folder-file:src/calculator.mjs");
      const largeCardSize=largeCard?{width:largeCard.offsetWidth,height:largeCard.offsetHeight}:null;
      applyInterfaceSettings(originalInterfaceSettings);
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      const cardSizing={standard:standardCardSize,large:largeCardSize,restored:interfaceSettings.cardTextSize};
      const chatModelBefore=document.getElementById("codexModel")?.value||"";
      if(codeMapDescriptionModelSelect.options.length>1){
        codeMapDescriptionModelSelect.selectedIndex=codeMapDescriptionModelSelect.selectedIndex===0?1:0;
        codeMapDescriptionModelSelect.dispatchEvent(new Event("change",{bubbles:true}));
      }
      const independentModel={
        descriptionModel:codeMapDescriptionModelSelect.value,
        chatModelBefore,
        chatModelAfter:document.getElementById("codexModel")?.value||"",
        stored:localStorage.getItem(CODE_MAP_DESCRIPTION_MODEL_KEY),
        reasoningOptions:codeMapDescriptionReasoningSelect.options.length
      };
      codeMapDescriptionScopeAll.click();
      const allScope={pressed:codeMapDescriptionScopeAll.getAttribute("aria-pressed"),label:codeMapAnalyzeDescriptionsButton.textContent};
      codeMapDescriptionScopeSelected.click();
      const selectedScope={pressed:codeMapDescriptionScopeSelected.getAttribute("aria-pressed"),label:codeMapAnalyzeDescriptionsButton.textContent};
      const scopeSwitch={all:allScope,selected:selectedScope,stored:localStorage.getItem(CODE_MAP_DESCRIPTION_SCOPE_KEY)};
      const descriptionControls={
        updateChanged:codeMapDescriptionUpdateChanged.checked,
        model:codeMapDescriptionModelSelect.value,
        modelLabel:codeMapDescriptionModelSelect.selectedOptions[0]?.textContent||"",
        reasoning:codeMapDescriptionReasoningSelect.value,
        scope:codeMapDescriptionScopeMode,
        startLabel:codeMapAnalyzeDescriptionsButton.textContent,
        compact:(()=>{
          const capsule=codeMapDescriptionSettings.getBoundingClientRect(),modelTitle=codeMapDescriptionModelSelect.closest(".code-map-description-field").querySelector(".code-map-description-field-title").getBoundingClientRect(),model=codeMapDescriptionModelSelect.getBoundingClientRect(),reasoningTitle=codeMapDescriptionReasoningSelect.closest(".code-map-description-field").querySelector(".code-map-description-field-title").getBoundingClientRect(),reasoning=codeMapDescriptionReasoningSelect.getBoundingClientRect(),controls=codeMapAnalyzeDescriptionsButton.closest(".code-map-description-controls").getBoundingClientRect();
          return {sameCapsule:[codeMapAnalyzeDescriptionsButton,codeMapPauseDescriptionsButton,codeMapStopDescriptionsButton].every(item=>item.closest("#codeMapDescriptionSettings")===codeMapDescriptionSettings),modelLeft:modelTitle.right<=model.left+.5,reasoningLeft:reasoningTitle.right<=reasoning.left+.5,controlsInside:controls.left>=capsule.left&&controls.right<=capsule.right&&controls.top>=capsule.top&&controls.bottom<=capsule.bottom};
        })()
      };
      return {before,after,cardSizing,folderNaming,folderRefresh,relationUi,externalRefresh,staleFolderNavigation,descriptionControls,independentModel,scopeSwitch,paths:tree.entries.map(item=>item.path)};
    },projectRoot);
    const openDeleteConfirmation=async()=>{
      const confirmationPromise=application.waitForEvent("window");
      await page.evaluate(()=>{
        const card=[...document.querySelectorAll(".code-map-folder-node")].find(item=>item.dataset.codeNodeId==="folder-file:src/delete-via-ui.txt");
        const button=card?.querySelector('[data-folder-action="delete"]');
        if(!button)throw new Error("Delete action was not rendered for the test file.");
        button.click();
      });
      const confirmation=await confirmationPromise;
      await confirmation.waitForSelector("#confirm:not([disabled])");
      const intent=await confirmation.evaluate(()=>({title:document.getElementById("title")?.textContent,target:document.getElementById("target")?.textContent}));
      return {confirmation,intent};
    };
    const firstConfirmation=await openDeleteConfirmation();
    const deleteLayout=await firstConfirmation.confirmation.evaluate(()=>{
      const root=document.documentElement,body=document.body,actions=document.querySelector(".actions")?.getBoundingClientRect(),confirm=document.getElementById("confirm")?.getBoundingClientRect();
      return {
        inner:{width:window.innerWidth,height:window.innerHeight},
        root:{clientWidth:root.clientWidth,clientHeight:root.clientHeight,scrollWidth:root.scrollWidth,scrollHeight:root.scrollHeight},
        body:{clientWidth:body.clientWidth,clientHeight:body.clientHeight,scrollWidth:body.scrollWidth,scrollHeight:body.scrollHeight},
        actions:actions&&{left:actions.left,right:actions.right,top:actions.top,bottom:actions.bottom},
        confirm:confirm&&{left:confirm.left,right:confirm.right,top:confirm.top,bottom:confirm.bottom}
      };
    });
    if(deleteLayout.root.scrollWidth>deleteLayout.root.clientWidth||deleteLayout.root.scrollHeight>deleteLayout.root.clientHeight||deleteLayout.body.scrollWidth>deleteLayout.body.clientWidth||deleteLayout.body.scrollHeight>deleteLayout.body.clientHeight||!deleteLayout.actions||deleteLayout.actions.right>deleteLayout.inner.width||deleteLayout.actions.bottom>deleteLayout.inner.height||!deleteLayout.confirm)throw new Error(`Delete confirmation overflowed its fixed content area: ${JSON.stringify(deleteLayout)}`);
    await firstConfirmation.confirmation.screenshot({path:path.join(screenshotRoot,"delete-confirmation.png"),fullPage:false});
    await Promise.all([firstConfirmation.confirmation.waitForEvent("close"),firstConfirmation.confirmation.evaluate(()=>document.getElementById("cancel").click())]);
    const afterCancel=await page.evaluate(async()=>Boolean((await window.desktopAPI.codeMap.projectTree()).entries.find(item=>item.path==="src/delete-via-ui.txt")));
    const secondConfirmation=await openDeleteConfirmation();
    await Promise.all([secondConfirmation.confirmation.waitForEvent("close"),secondConfirmation.confirmation.evaluate(()=>document.getElementById("confirm").click())]);
    await page.waitForFunction(async()=>!(await window.desktopAPI.codeMap.projectTree()).entries.some(item=>item.path==="src/delete-via-ui.txt"));
    const deletion={modalOpened:firstConfirmation.intent.target==="src/delete-via-ui.txt"&&/Удалить файл/.test(firstConfirmation.intent.title||""),cancelKeptFile:afterCancel,removed:true};
    const result={...mapResult,deletion};
    await page.screenshot({path:path.join(screenshotRoot,"descriptions-current-and-modified.png"),fullPage:false});
    if(result.before.title!=="calculator.mjs"||result.before.status!=="актуально"||!result.before.description?.includes("математические")||result.before.ports?.length!==0)throw new Error(`Description card did not render current data: ${JSON.stringify(result.before)}`);
    if(result.after.status!=="изменено"||!result.after.classes?.includes("description-modified"))throw new Error(`Changed source did not mark the card modified: ${JSON.stringify(result.after)}`);
    if(result.cardSizing?.standard?.width!==236||result.cardSizing?.standard?.height!==140||result.cardSizing?.large?.width<=result.cardSizing?.standard?.width||result.cardSizing?.large?.height<=result.cardSizing?.standard?.height||result.cardSizing?.restored!=="normal")throw new Error(`Folder card text sizing changed the standard or failed to enlarge geometry: ${JSON.stringify(result.cardSizing)}`);
    if(result.folderNaming?.title!=="Development"||result.folderNaming?.subtitle!=="РАЗРАБОТКА")throw new Error(`Folder naming is not English first and exact Russian second: ${JSON.stringify(result.folderNaming)}`);
    if(!result.folderRefresh?.keptCodeIndex||result.folderRefresh.mode!=="folders"||result.folderRefresh.button!=="Обновить папки")throw new Error(`Folder refresh started or replaced the code scan: ${JSON.stringify(result.folderRefresh)}`);
    if(result.relationUi?.folder?.title!=="Связи папки"||!result.relationUi.folder.sections.some(item=>/Используется в/.test(item))||!result.relationUi.folder.relatedFolders.includes("features")||!result.relationUi.folder.examples.includes("features/report.mjs")||result.relationUi.folder.canvasLines!==0)throw new Error(`Folder relations were not aggregated in the right panel only: ${JSON.stringify(result.relationUi?.folder)}`);
    if(result.relationUi?.file?.title!=="Связи файла"||!result.relationUi.file.relatedFiles.includes("features/report.mjs")||!/Входящих/.test(result.relationUi.file.text||""))throw new Error(`File relations were not rendered in the right panel: ${JSON.stringify(result.relationUi?.file)}`);
    if(result.relationUi?.external?.externalCount<1||!/node:fs\/promises/.test(result.relationUi.external.text||""))throw new Error(`External folder dependencies were not separated: ${JSON.stringify(result.relationUi?.external)}`);
    if(!result.relationUi?.navigation?.folder?.button||result.relationUi.navigation.folder.selected!=="features"||result.relationUi.navigation.folder.treeFile!==null||result.relationUi.navigation.folder.tab!=="relations"||result.relationUi.navigation.folder.canvasLines!==0)throw new Error(`Related folder navigation changed the canvas or selected the wrong folder: ${JSON.stringify(result.relationUi?.navigation?.folder)}`);
    if(!result.relationUi?.navigation?.file?.button||!result.relationUi.navigation.file.opened)throw new Error(`Related file navigation did not open the selected file: ${JSON.stringify(result.relationUi?.navigation?.file)}`);
    if(!result.externalRefresh?.exists||result.externalRefresh.card!=="external-folder-refresh"||result.externalRefresh.foldersAfter!==result.externalRefresh.foldersBefore+1||!result.externalRefresh.sidebar.includes(`${result.externalRefresh.foldersAfter} папок`)||!result.externalRefresh.rootMeta.includes(`${result.externalRefresh.foldersAfter} папок`)||result.externalRefresh.toastError)throw new Error(`Folder refresh did not reread the real project tree and update counters: ${JSON.stringify(result.externalRefresh)}`);
    if(result.staleFolderNavigation?.opened||result.staleFolderNavigation?.stillInTree||result.staleFolderNavigation?.stillOnCanvas)throw new Error(`A deleted external folder was still available for navigation: ${JSON.stringify(result.staleFolderNavigation)}`);
    if(typeof result.descriptionControls?.updateChanged!=="boolean"||!result.descriptionControls?.model||!result.descriptionControls?.modelLabel||!result.descriptionControls?.reasoning||result.descriptionControls?.scope!=="selected"||!/выбранное/i.test(result.descriptionControls?.startLabel||"")||!result.descriptionControls?.compact?.sameCapsule||!result.descriptionControls.compact.modelLeft||!result.descriptionControls.compact.reasoningLeft||!result.descriptionControls.compact.controlsInside)throw new Error(`Description controls were not rendered correctly: ${JSON.stringify(result.descriptionControls)}`);
    if(!result.independentModel?.descriptionModel||result.independentModel?.chatModelBefore!==result.independentModel?.chatModelAfter||result.independentModel?.stored!==result.independentModel?.descriptionModel||result.independentModel?.reasoningOptions<1)throw new Error(`Description model selection was not independent and persistent: ${JSON.stringify(result.independentModel)}`);
    if(result.scopeSwitch?.all?.pressed!=="true"||!/весь проект/i.test(result.scopeSwitch?.all?.label||"")||result.scopeSwitch?.selected?.pressed!=="true"||!/выбранное/i.test(result.scopeSwitch?.selected?.label||"")||result.scopeSwitch?.stored!=="selected")throw new Error(`Description scope selector did not switch cleanly: ${JSON.stringify(result.scopeSwitch)}`);
    if(!result.deletion?.modalOpened||!result.deletion?.cancelKeptFile||!result.deletion?.removed)throw new Error(`Custom deletion flow failed: ${JSON.stringify(result.deletion)}`);
    if(errors.length)throw new Error(`Renderer errors:\n${errors.join("\n")}`);
    const report={ok:true,projectRoot,screenshot:path.join(screenshotRoot,"descriptions-current-and-modified.png"),result};
    await fs.writeFile(path.join(projectRoot,"report.json"),JSON.stringify(report,null,2),"utf8");
    process.stdout.write(`${JSON.stringify(report,null,2)}\n`);
  }finally{await application.close();}
}

main().catch(error=>{process.stderr.write(`${error.stack||error.message}\n`);process.exitCode=1;});
